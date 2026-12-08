package io.github.jorphex.wren.vault

import android.os.SystemClock
import androidx.fragment.app.FragmentActivity
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.Collections

internal enum class AndroidSecretFlowCreateAdmission {
  ALLOW,
  RECONCILIATION_REQUIRED,
  MAINTENANCE_REQUIRED,
  RECOVERY_REQUIRED,
}

internal object AndroidSecretFlowCreateAdmissionPolicy {
  fun evaluate(
    reconciled: Boolean,
    maintenanceRequired: Boolean,
    recoverableVaultIds: Set<String>,
  ): AndroidSecretFlowCreateAdmission = when {
    !reconciled -> AndroidSecretFlowCreateAdmission.RECONCILIATION_REQUIRED
    maintenanceRequired -> AndroidSecretFlowCreateAdmission.MAINTENANCE_REQUIRED
    recoverableVaultIds.isNotEmpty() -> AndroidSecretFlowCreateAdmission.RECOVERY_REQUIRED
    else -> AndroidSecretFlowCreateAdmission.ALLOW
  }
}

class WrenVaultModule : Module() {
  private var signedChainProfiles: AndroidSignedChainProfileStore? = null
  private var coordinator: AndroidVaultCoordinator? = null
  private var backupMarkers: AndroidVaultBackupMarkerStore? = null
  private var secretFlow: AndroidSecretFlowController? = null
  private var seedChildDerivation: AndroidSeedChildDerivationController? = null
  private var signingFlow: AndroidSigningFlowLifecycle? = null
  private var authorizedVaultDeletion: AuthorizedVaultDeletion? = null
  private val walletCallSessions = AndroidWalletCallSessionRegistry()
  private var walletCallReview: AndroidWalletCallBundleReviewController? = null
  private var walletCallSigningFlow: AndroidWalletCallSignNextLifecycle? = null
  private val vaultSnapshots = AndroidReconciliationSnapshotStore(VaultSnapshot())

  override fun definition() = ModuleDefinition {
    Name("WrenVault")
    Constant("qualificationBuild") { AndroidBuildCapabilities.qualificationBuild }
    Constant("nativeSigningEnabled") { AndroidBuildCapabilities.secretFlowsEnabled }

    OnCreate {
      AndroidSweepContinuationRegistry.clear()
      clearAdmissionSnapshots()
      coordinator = appContext.reactContext?.let(::AndroidVaultCoordinator)
      backupMarkers = appContext.reactContext?.let(::AndroidVaultBackupMarkerStore)
      if (AndroidBuildCapabilities.secretFlowsEnabled) {
        signedChainProfiles = appContext.reactContext?.let { context ->
          val issuer = AndroidSignedChainProfileVerifier.issuer(BuildConfig.WREN_NETWORK_PROFILE_ISSUER_SPKI)
          AndroidSignedChainProfileStore(context, issuer)
        }
      }
      AndroidChainSigningProfiles.replaceImported(signedChainProfiles?.load().orEmpty())
    }

    OnActivityEntersBackground {
      // OnUserLeavesActivity normally clears while clipboard reads are still permitted. This
      // generation-owned fallback handles non-user background transitions without trusting a
      // focus-restricted clipboard read.
      AndroidPrivateKeyClipboardOwner.clearAtBackground()
      val preserveSystemPicker = secretFlow?.isKeystoreDocumentPickerInFlight() == true
      AndroidSweepContinuationRegistry.clear()
      interruptWalletCallSigningFlow()
      walletCallSessions.cancel()
      walletCallReview?.interrupt(); walletCallReview = null
      if (!preserveSystemPicker) {
        secretFlow?.interruptForLifecycle()
        secretFlow = null
      }
      seedChildDerivation?.interruptForLifecycle()
      seedChildDerivation = null
      signingFlow?.interruptForLifecycle()
      signingFlow = null
      clearDeleteAuthorization()
      if (!preserveSystemPicker) {
        enterBackgroundAndClearAdmissionSnapshots()
        coordinator?.lock()
      }
    }

    OnActivityEntersForeground {
      vaultSnapshots.enterForeground()
      AndroidPrivateKeyClipboardOwner.retryClear()
    }

    OnUserLeavesActivity {
      // Clipboard ownership outlives the dialog that exposed the key. Clear through the
      // process-wide owner even when timeout or settlement has already released secretFlow.
      AndroidPrivateKeyClipboardOwner.clearBeforeUserLeaves()
    }

    OnDestroy {
      AndroidSweepContinuationRegistry.clear()
      interruptWalletCallSigningFlow()
      walletCallSessions.cancel()
      walletCallReview?.interrupt(); walletCallReview = null
      secretFlow?.interruptForLifecycle()
      secretFlow = null
      seedChildDerivation?.interruptForLifecycle()
      seedChildDerivation = null
      signingFlow?.interruptForLifecycle()
      signingFlow = null
      clearDeleteAuthorization()
      enterBackgroundAndClearAdmissionSnapshots()
      coordinator?.lock()
      coordinator = null
      backupMarkers = null
      signedChainProfiles = null
      AndroidChainSigningProfiles.replaceImported(emptyList())
    }

    AsyncFunction("getSigningProfilesAsync") {
      signingProfilesState()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("inspectSigningProfileAsync") { envelope: String ->
      signedChainProfiles?.inspect(envelope)?.toWire()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("importSigningProfileAsync") { envelope: String ->
      val store = signedChainProfiles
      if (store == null || secureOperationBusy() || store.install(envelope) == null) {
        null
      } else {
        AndroidChainSigningProfiles.replaceImported(store.load())
        signingProfilesState()
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("retireSigningProfileAsync") { chainId: String ->
      val store = signedChainProfiles
      if (store != null && !store.retire(chainId)) {
        null
      } else {
        AndroidChainSigningProfiles.replaceImported(store?.load() ?: emptyList())
        signingProfilesState()
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("reconcileSigningProfilesAsync") { registeredChainIds: List<String> ->
      val store = signedChainProfiles
      val registered = registeredChainIds.toSet()
      store?.retireMissing(registered)
      AndroidChainSigningProfiles.replaceImported(store?.load().orEmpty().filter { it.id in registered })
      signingProfilesState()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("getStatusAsync") {
      mapOf(
        "schemaVersion" to 8,
        "implementation" to "foundation-core-canary",
        "coreAbiVersion" to WrenCoreNative.abiVersion(),
        "coreSelfTestPassed" to WrenCoreNative.selfTest(),
        "locked" to true,
        "walletCount" to 0,
        "qualificationBuild" to AndroidBuildCapabilities.qualificationBuild,
        "canStoreSecrets" to AndroidBuildCapabilities.secretFlowsEnabled,
        "canImportKeystore" to AndroidBuildCapabilities.web3KeystoreImportEnabled,
        "canDeriveSeedAccounts" to AndroidBuildCapabilities.seedDerivationEnabled,
        "canSignPersonalMessage" to AndroidBuildCapabilities.personalSigningEnabled,
        "canSignEip712V3" to AndroidBuildCapabilities.eip712V3SigningEnabled,
        "canSignEip712V4" to AndroidBuildCapabilities.eip712V4SigningEnabled,
        "canSignNativeTransfer" to AndroidBuildCapabilities.nativeTransferSigningEnabled,
        "canEditEip1559Fees" to AndroidBuildCapabilities.eip1559FeeEditEnabled,
        "canSignContractCall" to AndroidBuildCapabilities.contractCallSigningEnabled,
        "canTransferErc20" to AndroidBuildCapabilities.erc20TransferSigningEnabled,
        "canRevokeEip7702" to AndroidBuildCapabilities.eip7702RevocationSigningEnabled,
        "canSignEip1559Replacement" to AndroidBuildCapabilities.eip1559ReplacementSigningEnabled,
        "canSignSweepCall" to AndroidBuildCapabilities.sweepCallSigningEnabled,
        "canExecuteWalletCalls" to AndroidBuildCapabilities.walletCallSigningEnabled,
        "canExecuteEarnWorkflow" to AndroidBuildCapabilities.earnWorkflowEnabled,
      )
    }

    AsyncFunction("lockAsync") {
      AndroidSweepContinuationRegistry.clear()
      interruptWalletCallSigningFlow()
      walletCallSessions.cancel()
      walletCallReview?.interrupt(); walletCallReview = null
      secretFlow?.interruptForLifecycle()
      secretFlow = null
      seedChildDerivation?.interruptForLifecycle()
      seedChildDerivation = null
      signingFlow?.interruptForLifecycle()
      signingFlow = null
      clearDeleteAuthorization()
      clearAdmissionSnapshots()
      coordinator?.lock()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("reconcileAsync") { reconciliationRequest: Map<String, Any?> ->
      AndroidSweepContinuationRegistry.clear()
      interruptWalletCallSigningFlow()
      walletCallSessions.cancel()
      walletCallReview?.interrupt(); walletCallReview = null
      val reconciliationEpoch = vaultSnapshots.begin()
        ?: throw IllegalStateException("Native vault reconciliation is unavailable")
      val admitted = try {
        parseReconciliationRequest(reconciliationRequest)
      } catch (error: IllegalArgumentException) {
        clearAdmissionSnapshots(reconciliationEpoch)
        throw error
      }
      val activeCoordinator = coordinator
      val markerStore = backupMarkers
      if (activeCoordinator == null || markerStore == null) {
        clearAdmissionSnapshots(reconciliationEpoch)
        throw IllegalStateException("Native vault is unavailable")
      }
      when (val reconciliation = activeCoordinator.reconcileInventory(admitted.preservedVaultIds)) {
        is AndroidVaultReconciliationResult.Reconciled -> {
          val candidates = reconciliation.report.recoverableCompleteUnadmittedVaultIds.sorted()
          val pending = admitted.operationalVaultKinds
            .filter { (_, accountType) -> accountType == "seed" }
            .keys
            .filterNot(markerStore::isVerified)
            .sorted()
          val nextSnapshot = VaultSnapshot(
            reconciled = true,
            recoverableVaultIds = Collections.unmodifiableSet(candidates.toSet()),
            admittedVaultKinds = admitted.operationalVaultKinds,
            admittedSigners = admitted.operationalSigners,
            selectedSigner = admitted.selectedSigner,
            pendingBackupVaultIds = Collections.unmodifiableSet(pending.toSet()),
            deletingVaultIds = admitted.deletingVaultIds,
            occupiedAddresses = admitted.occupiedAddresses,
            selectedChainAuthority = admitted.selectedChainAuthority,
          )
          if (!vaultSnapshots.publish(reconciliationEpoch, nextSnapshot)) {
            throw IllegalStateException("Native vault reconciliation was interrupted")
          }
          mapOf("recoverableVaultIds" to candidates, "pendingBackupVaultIds" to pending)
        }
        is AndroidVaultReconciliationResult.Failed -> {
          if (BuildConfig.WREN_QUALIFICATION_BUILD) {
            android.util.Log.w(
              "WrenVaultReconcile",
              "reconciliation failed: ${reconciliation.reason}",
            )
          }
          clearAdmissionSnapshots(reconciliationEpoch)
          throw IllegalStateException("Native vault reconciliation failed")
        }
      }
    }

    AsyncFunction("presentSecretFlowAsync") { request: Map<String, Any?>, promise: Promise ->
      val isKeystoreImport = request["kind"] == "importKeystore"
      if (isKeystoreImport && !AndroidBuildCapabilities.web3KeystoreImportEnabled) {
        promise.reject(
          "E_KEYSTORE_IMPORT_UNAVAILABLE",
          "Keystore import is not enabled in this build.",
          null,
        )
      } else if (!isKeystoreImport && !AndroidBuildCapabilities.secretFlowsEnabled) {
        promise.reject(
          "E_SECRET_FLOW_UNAVAILABLE",
          "Secure wallet flows are not enabled in this build.",
          null,
        )
      } else {
        val activeCoordinator = coordinator
        val activity = appContext.currentActivity as? FragmentActivity
        when {
          activeCoordinator == null || activity == null -> {
            promise.reject(
              "E_SECRET_FLOW_UNAVAILABLE",
              "The secure wallet screen is unavailable.",
              null,
            )
          }
          secureOperationBusy() -> {
            promise.reject(
              "E_SECRET_FLOW_BUSY",
              "A secure wallet operation is already in progress.",
              null,
            )
          }
          else -> {
            val parsed = AndroidSecretFlowRequestParser.parse(request)
            val snapshot = vaultSnapshots.current()
            val recoverableVaultIds = snapshot.recoverableVaultIds
            val admittedVaultKinds = snapshot.admittedVaultKinds
            val pendingBackupVaultIds = snapshot.pendingBackupVaultIds
            val deletingVaultIds = snapshot.deletingVaultIds
            val createsOrImports = when (parsed) {
              is AndroidSecretFlowRequest.CreateSeed,
              AndroidSecretFlowRequest.CreatePrivateKey,
              AndroidSecretFlowRequest.ImportMnemonic,
              AndroidSecretFlowRequest.ImportPrivateKey,
              AndroidSecretFlowRequest.ImportKeystore -> true
              else -> false
            }
            val createAdmission = if (createsOrImports) {
              AndroidSecretFlowCreateAdmissionPolicy.evaluate(
                snapshot.reconciled,
                activeCoordinator.maintenanceRequired(),
                recoverableVaultIds,
              )
            } else {
              AndroidSecretFlowCreateAdmission.ALLOW
            }
            if (createAdmission != AndroidSecretFlowCreateAdmission.ALLOW) {
              when (createAdmission) {
                AndroidSecretFlowCreateAdmission.RECONCILIATION_REQUIRED -> promise.reject(
                  "E_SECRET_FLOW_RECONCILIATION_REQUIRED",
                  "Secure wallet status must refresh before another wallet can be added.",
                  null,
                )
                AndroidSecretFlowCreateAdmission.MAINTENANCE_REQUIRED -> promise.reject(
                  "E_SECRET_FLOW_MAINTENANCE_REQUIRED",
                  "Secure storage cleanup must finish before another wallet can be added.",
                  null,
                )
                AndroidSecretFlowCreateAdmission.RECOVERY_REQUIRED -> promise.reject(
                  "E_SECRET_FLOW_RECOVERY_REQUIRED",
                  "Finish the wallet already saved on this device before adding another.",
                  null,
                )
                AndroidSecretFlowCreateAdmission.ALLOW -> Unit
              }
            } else if (
              parsed == null ||
              (parsed === AndroidSecretFlowRequest.ImportKeystore &&
                snapshot.selectedChainAuthority == null) ||
              (parsed is AndroidSecretFlowRequest.RecoverInterrupted &&
                parsed.vaultId !in recoverableVaultIds) ||
              (parsed is AndroidSecretFlowRequest.RevealMnemonic &&
                admittedVaultKinds[parsed.vaultId] != "seed") ||
              (parsed is AndroidSecretFlowRequest.RevealPrivateKey &&
                admittedVaultKinds[parsed.vaultId] != "private-key") ||
              (parsed is AndroidSecretFlowRequest.VerifySeedBackup &&
                admittedVaultKinds[parsed.vaultId] != "seed") ||
              (parsed is AndroidSecretFlowRequest.VerifySeedBackup &&
                parsed.vaultId !in pendingBackupVaultIds) ||
              (parsed is AndroidSecretFlowRequest.DeleteVault &&
                parsed.vaultId !in deletingVaultIds &&
                parsed.vaultId !in admittedVaultKinds)
            ) {
              promise.reject(
                "E_SECRET_FLOW_INVALID_REQUEST",
                "The secure wallet request is invalid.",
                null,
              )
            } else {
              AndroidSecretFlowController(
                activity,
                activeCoordinator,
                backupMarkers!!,
                parsed,
                promise,
                { secretFlow = null },
                ::authorizeVaultDeletion,
                { address ->
                  when {
                    vaultSnapshots.current() !== snapshot -> AndroidVaultAddressAdmissionState.STALE
                    address in snapshot.occupiedAddresses -> AndroidVaultAddressAdmissionState.DUPLICATE
                    else -> AndroidVaultAddressAdmissionState.AVAILABLE
                  }
                },
                { address ->
                  when {
                    vaultSnapshots.current() !== snapshot -> AndroidVaultAddressAdmissionState.STALE
                    AndroidSeedChildDerivationPublicAddress.checksummed(address).lowercase() in snapshot.occupiedAddresses ->
                      AndroidVaultAddressAdmissionState.DUPLICATE
                    else -> AndroidVaultAddressAdmissionState.AVAILABLE
                  }
                },
              ).also {
                secretFlow = it
                it.present()
              }
            }
          }
        }
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("deleteAuthorizedVaultAsync") { vaultId: String ->
      if (!AndroidBuildCapabilities.secretFlowsEnabled) {
        throw IllegalStateException("Native vault deletion is unavailable")
      }
      val authorization = authorizedVaultDeletion
      clearDeleteAuthorization()
      val activeCoordinator = coordinator
      val markerStore = backupMarkers
      if (
        authorization == null ||
        authorization.vaultId != vaultId ||
        authorization.isExpired() ||
        !AndroidVaultCryptography.isValidVaultId(vaultId) ||
        vaultId !in vaultSnapshots.current().deletingVaultIds ||
        activeCoordinator == null ||
        markerStore == null ||
        secureOperationBusy()
      ) {
        throw IllegalStateException("Native vault deletion is unavailable")
      }

      // This call is deliberately synchronous. Once coordinator deletion begins, lifecycle lock
      // leaves State.Deleting alone so envelope-before-key cleanup reaches a terminal result.
      when (val deletion = activeCoordinator.deleteVault(vaultId)) {
        AndroidVaultDeleteResult.Deleted,
        AndroidVaultDeleteResult.Missing -> {
          markerStore.delete(vaultId) // A marker is non-authoritative; cleanup is best effort.
          mapOf("outcome" to "completed")
        }
        is AndroidVaultDeleteResult.Failed ->
          throw IllegalStateException("Native vault deletion failed")
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("deriveSeedAccountAsync") { request: Map<String, Any?>, promise: Promise ->
      // This literal gate must remain before parsing, snapshot lookup, authentication, or opening
      // a vault. The public capability remains unavailable until its full rollout is approved.
      if (!AndroidBuildCapabilities.seedDerivationEnabled) {
        promise.reject(
          "E_SEED_CHILD_DERIVATION_UNAVAILABLE",
          "Seed account derivation is not enabled in this build.",
          null,
        )
      } else {
        val activeCoordinator = coordinator
        val activity = appContext.currentActivity as? FragmentActivity
        val parsed = AndroidSeedChildDerivationRequestParser.parse(request)
        val snapshot = vaultSnapshots.current()
        val admission = seedChildDerivationAdmission(snapshot)
        when {
          activeCoordinator == null || activity == null -> promise.reject(
            "E_SEED_CHILD_DERIVATION_UNAVAILABLE",
            "Seed account derivation is unavailable.",
            null,
          )
          secureOperationBusy() -> promise.reject(
            "E_SEED_CHILD_DERIVATION_BUSY",
            "A secure wallet operation is already in progress.",
            null,
          )
          parsed == null || !AndroidSeedChildDerivationPolicy.isAdmitted(admission, parsed) ->
            promise.reject(
              "E_SEED_CHILD_DERIVATION_INVALID_REQUEST",
              "Seed account derivation request is invalid.",
              null,
            )
          else -> AndroidSeedChildDerivationController(
            activity,
            activeCoordinator,
            parsed,
            // Snapshot publication is revocation: this exact identity is checked before opening,
            // after device authentication, and again before returning the derived public child.
            { vaultSnapshots.current() === snapshot &&
              AndroidSeedChildDerivationPolicy.isAdmitted(seedChildDerivationAdmission(snapshot), parsed) },
            { vaultSnapshots.current() === snapshot &&
              AndroidSeedChildDerivationPolicy.isAdmitted(
                seedChildDerivationAdmission(vaultSnapshots.current()),
                parsed,
              ) },
            promise,
          ) { seedChildDerivation = null }.also {
            seedChildDerivation = it
            it.present()
          }
        }
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("presentSigningFlowAsync") { request: Map<String, Any?>, promise: Promise ->
      // Each request kind has an independent literal gate. Inspecting this one
      // discriminant selects no signing authority and keeps the disabled kind
      // from reaching its parser, analyzer, or native UI.
      val signingEnabled = when (request["kind"] as? String) {
        "personalSign" -> AndroidBuildCapabilities.personalSigningEnabled
        "eip712V4" -> AndroidBuildCapabilities.eip712V4SigningEnabled
        else -> false
      }
      if (!signingEnabled) {
        promise.reject(
          "E_SIGNING_FLOW_UNAVAILABLE",
          "Signing flows are not enabled in this build.",
          null,
        )
      } else {
        val activeCoordinator = coordinator
        val activity = appContext.currentActivity as? FragmentActivity
        when {
          activeCoordinator == null || activity == null -> {
            promise.reject(
              "E_SIGNING_FLOW_UNAVAILABLE",
              "The signing screen is unavailable.",
              null,
            )
          }
          secureOperationBusy() -> {
            promise.reject(
              "E_SIGNING_FLOW_BUSY",
              "A secure wallet operation is already in progress.",
              null,
            )
          }
          else -> {
            val snapshot = vaultSnapshots.current()
            val selectedSigner = snapshot.selectedSigner
            when (request["kind"] as? String) {
              "personalSign" -> {
                val parsed = AndroidPersonalSignRequestParser.parse(request, System.currentTimeMillis() / 1_000L)
                if (parsed == null || AndroidAdmittedSigner(parsed.vaultId, parsed.accountType, parsed.address, parsed.derivationPath) != selectedSigner) {
                  promise.reject("E_SIGNING_FLOW_INVALID_REQUEST", "Request is invalid", null)
                } else {
                  AndroidSigningFlowController(
                    activity,
                    activeCoordinator,
                    parsed,
                    {
                      vaultSnapshots.current() === snapshot &&
                        AndroidAdmittedSigner(
                          parsed.vaultId,
                          parsed.accountType,
                          parsed.address,
                          parsed.derivationPath,
                        ) == snapshot.selectedSigner
                    },
                    promise,
                  ) { signingFlow = null }.also { signingFlow = it; it.present() }
                }
              }
              "eip712V4" -> {
                val parsed = AndroidEip712RequestParser.parseV4(request, System.currentTimeMillis() / 1_000L)
                if (parsed == null || AndroidAdmittedSigner(parsed.vaultId, parsed.accountType, parsed.address, parsed.derivationPath) != selectedSigner) {
                  parsed?.typedDataBytes?.fill(0)
                  parsed?.addressBytes?.fill(0)
                  promise.reject("E_SIGNING_FLOW_INVALID_REQUEST", "Request is invalid", null)
                } else when (val analysis = AndroidEip712V4Analyzer.analyze(parsed)) {
                  is AndroidEip712V4AnalysisResult.Failed -> {
                    parsed.typedDataBytes.fill(0)
                    parsed.addressBytes.fill(0)
                    promise.reject("E_SIGNING_FLOW_INVALID_REQUEST", "Request is invalid", null)
                  }
                  is AndroidEip712V4AnalysisResult.Ready -> AndroidEip712V4SigningFlowController(
                    activity,
                    activeCoordinator,
                    parsed,
                    analysis.analysis,
                    {
                      vaultSnapshots.current() === snapshot &&
                        AndroidAdmittedSigner(
                          parsed.vaultId,
                          parsed.accountType,
                          parsed.address,
                          parsed.derivationPath,
                        ) == snapshot.selectedSigner
                    },
                    promise,
                  ) { signingFlow = null }.also { signingFlow = it; it.present() }
                }
              }
              else -> promise.reject("E_SIGNING_FLOW_INVALID_REQUEST", "Request is invalid", null)
            }
          }
        }
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("presentEip712V3SigningFlowAsync") {
        request: Map<String, Any?>,
        promise: Promise,
      ->
      // Independent ordinary-build gate. No request field is inspected before this check.
      if (!AndroidBuildCapabilities.eip712V3SigningEnabled) {
        promise.reject(
          "E_EIP712_V3_UNAVAILABLE",
          "Legacy EIP-712 V3 signing is not enabled in this build.",
          null,
        )
      } else {
        val activeCoordinator = coordinator
        val activity = appContext.currentActivity as? FragmentActivity
        when {
          activeCoordinator == null || activity == null -> promise.reject(
            "E_EIP712_V3_UNAVAILABLE",
            "The legacy typed-data review is unavailable.",
            null,
          )
          secureOperationBusy() -> promise.reject(
            "E_EIP712_V3_BUSY",
            "A secure wallet operation is already in progress.",
            null,
          )
          else -> {
            val snapshot = vaultSnapshots.current()
            val selectedSigner = snapshot.selectedSigner
            val parsed = AndroidEip712RequestParser.parseV3(
              request,
              System.currentTimeMillis() / 1_000L,
            )
            if (parsed == null || AndroidAdmittedSigner(
                parsed.request.vaultId,
                parsed.request.accountType,
                parsed.request.address,
                parsed.request.derivationPath,
              ) != selectedSigner
            ) {
              parsed?.request?.typedDataBytes?.fill(0)
              parsed?.request?.addressBytes?.fill(0)
              parsed?.sourceCommitmentBytes?.fill(0)
              promise.reject("E_EIP712_V3_INVALID_REQUEST", "Request is invalid", null)
            } else when (val analysis = AndroidEip712V3Analyzer.analyze(parsed)) {
              is AndroidEip712V3AnalysisResult.Failed -> {
                parsed.request.typedDataBytes.fill(0)
                parsed.request.addressBytes.fill(0)
                parsed.sourceCommitmentBytes.fill(0)
                promise.reject("E_EIP712_V3_INVALID_REQUEST", "Request is invalid", null)
              }
              is AndroidEip712V3AnalysisResult.Ready -> AndroidEip712V3SigningFlowController(
                activity,
                activeCoordinator,
                parsed,
                analysis.analysis,
                {
                  vaultSnapshots.current() === snapshot &&
                    AndroidAdmittedSigner(
                      parsed.request.vaultId,
                      parsed.request.accountType,
                      parsed.request.address,
                      parsed.request.derivationPath,
                    ) == snapshot.selectedSigner
                },
                promise,
              ) { signingFlow = null }.also { signingFlow = it; it.present() }
            }
          }
        }
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("cancelEip712V3SigningFlowAsync") { identity: String, promise: Promise ->
      (signingFlow as? AndroidEip712V3SigningFlowController)?.cancelForApplication(identity)
      promise.resolve(null)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("presentNativeTransferSigningFlowAsync") {
        request: Map<String, Any?>,
        promise: Promise,
      ->
      // This independent gate is intentionally checked before inspecting any request field.
      if (!AndroidBuildCapabilities.nativeTransferSigningEnabled) {
        promise.reject(
          "E_NATIVE_TRANSFER_UNAVAILABLE",
          "Native transfer signing is not enabled in this build.",
          null,
        )
      } else {
        val activeCoordinator = coordinator
        val activity = appContext.currentActivity as? FragmentActivity
        when {
          activeCoordinator == null || activity == null -> promise.reject(
            "E_NATIVE_TRANSFER_UNAVAILABLE",
            "The transfer review is unavailable.",
            null,
          )
          secureOperationBusy() -> promise.reject(
            "E_NATIVE_TRANSFER_BUSY",
            "A secure wallet operation is already in progress.",
            null,
          )
          else -> {
            val nowMs = System.currentTimeMillis()
            val parsed = AndroidNativeTransferRequestParser.parse(
              request - "addressSafety",
              nowMs,
            )
            val snapshot = vaultSnapshots.current()
            if (
              parsed == null ||
              !AndroidContractCallAdditionalFee.hasCurrentQuote(parsed.additionalFee) ||
              parsed.admittedSigner() != snapshot.selectedSigner ||
              AndroidSelectedChainAuthority(
                parsed.chain.id,
                parsed.configFingerprint,
              ) != snapshot.selectedChainAuthority
            ) {
              parsed?.clear()
              promise.reject(
                "E_NATIVE_TRANSFER_INVALID_REQUEST",
                "The transfer signing request is invalid.",
                null,
              )
            } else if (parsed.evidenceExpiresAtMs <= nowMs) {
              val identity = parsed.operationId
              parsed.clear()
              promise.resolve(mapOf("outcome" to "expired", "identity" to identity))
            } else when (val analysis = AndroidNativeTransferAnalyzer.analyze(parsed)) {
              is AndroidNativeTransferAnalysisResult.Failed -> {
                parsed.clear()
                promise.reject(
                  "E_NATIVE_TRANSFER_INVALID_REQUEST",
                  "The transfer signing request is invalid.",
                  null,
                )
              }
              is AndroidNativeTransferAnalysisResult.Ready -> {
                val pendingBackup = parsed.signer.vaultId in snapshot.pendingBackupVaultIds
                if (
                  (parsed.feeEdit != null && !AndroidBuildCapabilities.eip1559FeeEditEnabled) ||
                  !AndroidNativeTransferAnalyzer.validatesFeeEditSource(parsed, analysis.analysis) ||
                  AndroidNativeTransferReviewPolicy.review(
                    parsed,
                    analysis.analysis,
                    pendingBackup,
                  ) == null
                ) {
                  AndroidNativeTransferAnalyzer.clear(analysis.analysis)
                  parsed.clear()
                  promise.reject(
                    "E_NATIVE_TRANSFER_INVALID_REQUEST",
                    "The transfer signing request is invalid.",
                    null,
                  )
                } else {
                  AndroidNativeTransferSigningFlowController(
                    activity,
                    activeCoordinator,
                    parsed,
                    analysis.analysis,
                    pendingBackup,
                    {
                      // A review belongs to one exact reconciliation publication. Even an
                      // identical signer republished after authority was cleared must start a
                      // fresh review instead of reviving this one.
                      vaultSnapshots.current() === snapshot &&
                        AndroidChainSigningProfiles.isCurrent(parsed.chain, "native-transfer") &&
                        parsed.admittedSigner() == snapshot.selectedSigner &&
                        AndroidSelectedChainAuthority(
                          parsed.chain.id,
                          parsed.configFingerprint,
                        ) == snapshot.selectedChainAuthority
                    },
                    promise,
                    AndroidAddressSafety.parse(request["addressSafety"]),
                  ) { signingFlow = null }.also {
                    signingFlow = it
                    it.present()
                  }
                }
              }
            }
          }
        }
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("cancelNativeTransferSigningFlowAsync") { operationId: String, promise: Promise ->
      (signingFlow as? AndroidNativeTransferSigningFlowController)?.cancelForApplication(operationId)
      promise.resolve(null)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("presentEip1559ReplacementSigningFlowAsync") {
        request: Map<String, Any?>,
        promise: Promise,
      ->
      // Dedicated product boundary: ordinary builds reject before parsing any transaction bytes.
      if (!AndroidBuildCapabilities.eip1559ReplacementSigningEnabled) {
        promise.reject(
          "E_EIP1559_REPLACEMENT_UNAVAILABLE",
          "Replacement signing is not enabled in this build.",
          null,
        )
      } else {
        val activeCoordinator = coordinator
        val activity = appContext.currentActivity as? FragmentActivity
        when {
          activeCoordinator == null || activity == null -> promise.reject(
            "E_EIP1559_REPLACEMENT_UNAVAILABLE",
            "The replacement review is unavailable.",
            null,
          )
          secureOperationBusy() -> promise.reject(
            "E_EIP1559_REPLACEMENT_BUSY",
            "A secure wallet operation is already in progress.",
            null,
          )
          else -> {
            val nowMs = System.currentTimeMillis()
            val parsed = AndroidEip1559ReplacementRequestParser.parse(request, nowMs)
            val snapshot = vaultSnapshots.current()
            if (
              parsed == null || parsed.signer.admittedSigner() != snapshot.selectedSigner ||
              AndroidSelectedChainAuthority(
                "eip155:${parsed.admission.chainId}",
                parsed.configFingerprintHex,
              ) != snapshot.selectedChainAuthority
            ) {
              parsed?.clear()
              promise.reject(
                "E_EIP1559_REPLACEMENT_INVALID_REQUEST",
                "The replacement signing request is invalid.",
                null,
              )
            } else if (parsed.expiresAtMs <= nowMs) {
              val identity = parsed.operationId
              parsed.clear()
              promise.resolve(mapOf("outcome" to "expired", "identity" to identity))
            } else {
              val review = AndroidEip1559ReplacementReviewController(parsed) {
                vaultSnapshots.current() === snapshot &&
                  parsed.signer.admittedSigner() == snapshot.selectedSigner &&
                  AndroidSelectedChainAuthority(
                    "eip155:${parsed.admission.chainId}",
                    parsed.configFingerprintHex,
                  ) == snapshot.selectedChainAuthority
              }
              val facts = review.review(nowMs)
              if (facts == null) {
                review.clear()
                promise.reject(
                  "E_EIP1559_REPLACEMENT_INVALID_REQUEST",
                  "The replacement signing request is invalid.",
                  null,
                )
              } else {
                AndroidEip1559ReplacementSigningFlowController(
                  activity,
                  activeCoordinator,
                  parsed,
                  facts,
                  review,
                  parsed.signer.vaultId in snapshot.pendingBackupVaultIds,
                  {
                    vaultSnapshots.current() === snapshot &&
                      parsed.signer.admittedSigner() == snapshot.selectedSigner &&
                      AndroidSelectedChainAuthority(
                        "eip155:${parsed.admission.chainId}",
                        parsed.configFingerprintHex,
                      ) == snapshot.selectedChainAuthority
                  },
                  promise,
                ) { signingFlow = null }.also {
                  signingFlow = it
                  it.present()
                }
              }
            }
          }
        }
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("cancelEip1559ReplacementSigningFlowAsync") { operationId: String, promise: Promise ->
      // Cancellation is operation-scoped and idempotent. It does not call the
      // public vault lock surface or affect another secure flow.
      (signingFlow as? AndroidEip1559ReplacementSigningFlowController)
        ?.cancelForApplication(operationId)
      promise.resolve(null)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("presentSweepCallSigningFlowAsync") {
        request: Map<String, Any?>,
        promise: Promise,
      ->
      // Independent ordinary-build gate: no request field, parser, native snapshot, analyzer,
      // UI, authentication, or signing operation is touched while distribution remains closed.
      if (AndroidSweepCallLaunchGate.rejectsBeforeParse()) {
        promise.reject(
          "E_SWEEP_CALL_UNAVAILABLE",
          "Sweep call signing is not enabled in this build.",
          null,
        )
      } else {
        val activeCoordinator = coordinator
        val activity = appContext.currentActivity as? FragmentActivity
        val snapshot = vaultSnapshots.current()
        val selectedSigner = snapshot.selectedSigner
        when {
          activeCoordinator == null || activity == null || selectedSigner == null -> promise.reject(
            "E_SWEEP_CALL_UNAVAILABLE",
            "The Sweep call review is unavailable.",
            null,
          )
          secureOperationBusy() -> promise.reject(
            "E_SWEEP_CALL_BUSY",
            "A secure wallet operation is already in progress.",
            null,
          )
          else -> {
            val nowMs = System.currentTimeMillis()
            val parsed = AndroidSweepCallRequestParser.parse(request, selectedSigner, nowMs)
            if (parsed == null || parsed.admittedSigner() != selectedSigner ||
              parsed.selectedChainAuthority() != snapshot.selectedChainAuthority
            ) {
              parsed?.clear()
              promise.reject(
                "E_SWEEP_CALL_INVALID_REQUEST",
                "The Sweep call request is invalid.",
                null,
              )
            } else if (AndroidSweepContinuationRegistry.admit(parsed) == null) {
              parsed.clear()
              promise.reject(
                "E_SWEEP_CALL_INVALID_CONTINUATION",
                "The Sweep continuation is not held by this native session.",
                null,
              )
            } else if (parsed.expiresAtMs <= nowMs) {
              val identity = parsed.operationId
              parsed.clear()
              promise.resolve(mapOf("outcome" to "expired", "identity" to identity))
            } else {
              val admissionIsCurrent = {
                vaultSnapshots.current() === snapshot &&
                  parsed.admittedSigner() == snapshot.selectedSigner &&
                  parsed.selectedChainAuthority() == snapshot.selectedChainAuthority
              }
              val continuationAdmission = AndroidSweepContinuationRegistry.admit(parsed)
              val prepared: AndroidSweepPreparedProfile? = when {
                parsed.nativeTransfer != null -> when (
                  val analysis = AndroidNativeTransferAnalyzer.analyze(parsed.nativeTransfer)
                ) {
                  is AndroidNativeTransferAnalysisResult.Failed -> null
                  is AndroidNativeTransferAnalysisResult.Ready -> {
                    val review = AndroidNativeTransferReviewPolicy.review(
                      parsed.nativeTransfer,
                      analysis.analysis,
                      parsed.signer.vaultId in snapshot.pendingBackupVaultIds,
                    )
                    if (review == null) {
                      AndroidNativeTransferAnalyzer.clear(analysis.analysis)
                      null
                    } else AndroidSweepPreparedProfile.Native(
                      parsed.nativeTransfer,
                      analysis.analysis,
                      review,
                    )
                  }
                }
                parsed.erc20Transfer != null -> {
                  val review = AndroidErc20TransferReviewController(
                    parsed.erc20Transfer,
                    admissionIsCurrent,
                  )
                  review.review(nowMs)?.let {
                    AndroidSweepPreparedProfile.Erc20(parsed.erc20Transfer, it, review)
                  }
                }
                else -> null
              }
              if (prepared == null || continuationAdmission == null) {
                parsed.clear()
                promise.reject(
                  "E_SWEEP_CALL_INVALID_REQUEST",
                  "The Sweep call request is invalid.",
                  null,
                )
              } else {
                AndroidSweepCallSigningFlowController(
                  activity,
                  activeCoordinator,
                  parsed,
                  prepared,
                  continuationAdmission,
                  parsed.signer.vaultId in snapshot.pendingBackupVaultIds,
                  admissionIsCurrent,
                  promise,
                ) { signingFlow = null }.also {
                  signingFlow = it
                  it.present()
                }
              }
            }
          }
        }
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("cancelSweepCallSigningFlowAsync") { operationId: String, promise: Promise ->
      (signingFlow as? AndroidSweepCallSigningFlowController)
        ?.cancelForApplication(operationId)
      AndroidSweepContinuationRegistry.cancel(operationId)
      promise.resolve(null)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("clearSweepContinuationAsync") {
        continuationSessionId: String,
        promise: Promise,
      ->
      AndroidSweepContinuationRegistry.cancelSession(continuationSessionId)
      promise.resolve(null)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("presentEip7702RevocationSigningFlowAsync") {
        request: Map<String, Any?>,
        promise: Promise,
      ->
      // Independent literal-false distribution gate: do not inspect request fields while closed.
      if (!AndroidBuildCapabilities.eip7702RevocationSigningEnabled) {
        promise.reject("E_EIP7702_REVOCATION_UNAVAILABLE", "EIP-7702 delegation removal is not enabled in this build.", null)
      } else {
        val activeCoordinator = coordinator
        val activity = appContext.currentActivity as? FragmentActivity
        when {
          activeCoordinator == null || activity == null -> promise.reject("E_EIP7702_REVOCATION_UNAVAILABLE", "The delegation removal review is unavailable.", null)
          secureOperationBusy() -> promise.reject("E_EIP7702_REVOCATION_BUSY", "A secure wallet operation is already in progress.", null)
          else -> {
            val nowMs = System.currentTimeMillis()
            val parsed = AndroidEip7702RevocationRequestParser.parse(request, nowMs)
            val snapshot = vaultSnapshots.current()
            if (parsed == null || parsed.signer.admittedSigner() != snapshot.selectedSigner || AndroidSelectedChainAuthority(parsed.chainId, parsed.configFingerprint) != snapshot.selectedChainAuthority) {
              parsed?.clear()
              promise.reject("E_EIP7702_REVOCATION_INVALID_REQUEST", "The delegation removal request is invalid.", null)
            } else if (parsed.evidenceExpiresAtMs <= nowMs) {
              val identity = parsed.operationId
              parsed.clear()
              promise.resolve(mapOf("outcome" to "expired", "identity" to identity))
            } else when (val analyzed = AndroidEip7702RevocationAnalyzer.analyze(parsed)) {
              is AndroidEip7702RevocationAnalysisResult.Failed -> {
                parsed.clear()
                promise.reject("E_EIP7702_REVOCATION_INVALID_REQUEST", "The delegation removal request is invalid.", null)
              }
              is AndroidEip7702RevocationAnalysisResult.Ready -> {
                if (!AndroidEip7702RevocationAnalyzer.matches(parsed, analyzed.analysis)) {
                  AndroidEip7702RevocationAnalyzer.clear(analyzed.analysis)
                  parsed.clear()
                  promise.reject("E_EIP7702_REVOCATION_INVALID_REQUEST", "The delegation removal request is invalid.", null)
                } else {
                  AndroidEip7702RevocationSigningFlowController(
                    activity, activeCoordinator, parsed, analyzed.analysis,
                    { vaultSnapshots.current() === snapshot && parsed.signer.admittedSigner() == snapshot.selectedSigner && AndroidSelectedChainAuthority(parsed.chainId, parsed.configFingerprint) == snapshot.selectedChainAuthority },
                    promise,
                  ) { signingFlow = null }.also { signingFlow = it; it.present() }
                }
              }
            }
          }
        }
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("presentContractCallSigningFlowAsync") {
        request: Map<String, Any?>,
        promise: Promise,
      ->
      // Independent dormant gate: no request field, registry, core, or UI is touched while false.
      // Pre-enable blocker: configured-RPC observations remain advisory and are not repeated by
      // native code. The exact TypeScript preflight fingerprint is recomputed below, and the
      // selected chain/config authority is rebound through the reconciliation snapshot. Keep this
      // false until RPC/device qualification and the public capability rollout are resolved.
      if (!AndroidBuildCapabilities.contractCallSigningEnabled) {
        promise.reject(
          "E_CONTRACT_CALL_UNAVAILABLE",
          "Contract call signing is not enabled in this build.",
          null,
        )
      } else {
        val activeCoordinator = coordinator
        val activity = appContext.currentActivity as? FragmentActivity
        when {
          activeCoordinator == null || activity == null -> promise.reject(
            "E_CONTRACT_CALL_UNAVAILABLE",
            "The contract call review is unavailable.",
            null,
          )
          secureOperationBusy() -> promise.reject(
            "E_CONTRACT_CALL_BUSY",
            "A secure wallet operation is already in progress.",
            null,
          )
          else -> {
            val nowMs = System.currentTimeMillis()
            val parsed = AndroidContractCallRequestParser.parse(request - "addressSafety", nowMs, allowWalletConnectTransaction = true)
            val snapshot = vaultSnapshots.current()
            if (parsed == null || !AndroidContractCallAdditionalFee.hasCurrentQuote(parsed.additionalFee) ||
              parsed.admittedSigner() != snapshot.selectedSigner ||
              parsed.selectedChainAuthority() != snapshot.selectedChainAuthority
            ) {
              parsed?.clear()
              promise.reject(
                "E_CONTRACT_CALL_INVALID_REQUEST",
                "The contract call signing request is invalid.",
                null,
              )
            } else if (parsed.evidenceExpiresAtMs <= nowMs) {
              val identity = parsed.operationId
              parsed.clear()
              promise.resolve(mapOf("outcome" to "expired", "identity" to identity))
            } else when (val analysis = AndroidContractCallAnalyzer.analyze(parsed)) {
              is AndroidContractCallAnalysisResult.Failed -> {
                parsed.clear()
                promise.reject(
                  "E_CONTRACT_CALL_INVALID_REQUEST",
                  "The contract call signing request is invalid.",
                  null,
                )
              }
              is AndroidContractCallAnalysisResult.Ready -> {
                val pendingBackup = parsed.signer.vaultId in snapshot.pendingBackupVaultIds
                if ((parsed.feeEdit != null && !AndroidBuildCapabilities.eip1559FeeEditEnabled) ||
                  !AndroidContractCallAnalyzer.validatesFeeEditSource(parsed, analysis.analysis) ||
                  AndroidContractCallReviewPolicy.review(parsed, analysis.analysis, pendingBackup) == null
                ) {
                  AndroidContractCallAnalyzer.clear(analysis.analysis)
                  parsed.clear()
                  promise.reject(
                    "E_CONTRACT_CALL_INVALID_REQUEST",
                    "The contract call signing request is invalid.",
                    null,
                  )
                } else {
                  AndroidContractCallSigningFlowController(
                    activity,
                    activeCoordinator,
                    parsed,
                    analysis.analysis,
                    pendingBackup,
                    {
                      vaultSnapshots.current() === snapshot &&
                        AndroidChainSigningProfiles.isCurrent(parsed.chain, "contract-call") &&
                        parsed.admittedSigner() == snapshot.selectedSigner &&
                        parsed.selectedChainAuthority() == snapshot.selectedChainAuthority
                    },
                    promise,
                    AndroidAddressSafety.parse(request["addressSafety"]),
                  ) { signingFlow = null }.also {
                    signingFlow = it
                    it.present()
                  }
                }
              }
            }
          }
        }
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("cancelContractCallSigningFlowAsync") { operationId: String, promise: Promise ->
      (signingFlow as? AndroidContractCallSigningFlowController)?.cancelForApplication(operationId)
      promise.resolve(null)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("earnWorkflow") { request: Map<String, Any?>, promise: Promise ->
      // Earn has a separate literal-false production gate. It deliberately runs before touching
      // the outer workflow id, nested contract call, reconciliation snapshot, parser, core,
      // review UI, authentication, outbox, or any secret-bearing vault operation.
      if (AndroidEarnWorkflowLaunchGate.rejectsBeforeParse()) {
        promise.reject(
          "E_EARN_WORKFLOW_UNAVAILABLE",
          "Earn workflow signing is not enabled in this build.",
          null,
        )
      } else {
        val activeCoordinator = coordinator
        val activity = appContext.currentActivity as? FragmentActivity
        when {
          activeCoordinator == null || activity == null -> promise.reject(
            "E_EARN_WORKFLOW_UNAVAILABLE", "Earn review is unavailable.", null,
          )
          secureOperationBusy() -> promise.reject(
            "E_EARN_WORKFLOW_BUSY", "A secure wallet operation is already in progress.", null,
          )
          else -> {
            val nowMs = System.currentTimeMillis()
            val parsed = AndroidEarnWorkflowRequestParser.parse(request, nowMs)
            val snapshot = vaultSnapshots.current()
            if (parsed == null || !AndroidContractCallAdditionalFee.hasCurrentQuote(parsed.contractCall.additionalFee) ||
              parsed.contractCall.admittedSigner() != snapshot.selectedSigner ||
              parsed.contractCall.selectedChainAuthority() != snapshot.selectedChainAuthority
            ) {
              parsed?.clear()
              promise.reject("E_EARN_WORKFLOW_INVALID_REQUEST", "The Earn workflow request is invalid.", null)
            } else if (parsed.contractCall.evidenceExpiresAtMs <= nowMs) {
              val workflowId = parsed.workflowId
              val stepIndex = parsed.stepIndex
              val identity = parsed.contractCall.operationId
              parsed.clear()
              promise.resolve(mapOf(
                "workflowId" to workflowId,
                "stepIndex" to stepIndex,
                "contractCall" to mapOf("outcome" to "expired", "identity" to identity),
              ))
            } else {
              when (val analysis = AndroidContractCallAnalyzer.analyze(parsed.contractCall)) {
              is AndroidContractCallAnalysisResult.Failed -> {
                parsed.clear()
                promise.reject("E_EARN_WORKFLOW_INVALID_REQUEST", "The Earn workflow request is invalid.", null)
              }
              is AndroidContractCallAnalysisResult.Ready -> {
                val pendingBackup = parsed.contractCall.signer.vaultId in snapshot.pendingBackupVaultIds
                val review = AndroidEarnWorkflowReviewPolicy.review(parsed, pendingBackup)
                if (review == null) {
                  AndroidContractCallAnalyzer.clear(analysis.analysis)
                  parsed.clear()
                  promise.reject("E_EARN_WORKFLOW_INVALID_REQUEST", "The Earn workflow request is invalid.", null)
                } else AndroidEarnWorkflowSigningFlowController(
                  activity, activeCoordinator, parsed, analysis.analysis, review,
                  {
                    vaultSnapshots.current() === snapshot &&
                      parsed.contractCall.admittedSigner() == snapshot.selectedSigner &&
                      parsed.contractCall.selectedChainAuthority() == snapshot.selectedChainAuthority
                  },
                  promise,
                ) { signingFlow = null }.also {
                  signingFlow = it
                  it.present()
                }
              }
            }
            }
          }
        }
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("cancelEarnWorkflowSigningFlowAsync") { operationId: String, promise: Promise ->
      (signingFlow as? AndroidEarnWorkflowSigningFlowController)
        ?.cancelForApplication(operationId)
      promise.resolve(null)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("presentWalletCallBundleReviewAsync") {
        request: Map<String, Any?>,
        promise: Promise,
      ->
      // Independent EIP-5792 distribution gate. It is intentionally before
      // parser, reconciliation, review, authentication, and core finalizers.
      // A qualification-only implementation must remain behind the separate
      // build capability and must never make this method advertised by JS.
      if (!AndroidBuildCapabilities.walletCallSigningEnabled) {
        promise.reject(
          "E_WALLET_CALL_UNAVAILABLE",
          "Wallet-call signing is not enabled in this build.",
          null,
        )
      } else if (secureOperationBusy()) {
        promise.reject("E_WALLET_CALL_UNAVAILABLE", "Wallet-call review is unavailable.", null)
      } else {
        val activity = appContext.currentActivity as? FragmentActivity
        val parsed = AndroidWalletCallBundleReviewParser.parse(request, System.currentTimeMillis())
        if (activity == null || parsed == null) {
          promise.reject("E_WALLET_CALL_UNAVAILABLE", "Wallet-call review is unavailable.", null)
        } else {
          AndroidWalletCallBundleReviewController(
            activity,
            parsed,
            walletCallSessions,
            promise,
            AndroidAddressSafety.parse(request["addressSafety"]),
          ) {
            walletCallReview = null
          }.also { walletCallReview = it; it.present() }
        }
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("signNextWalletCallAsync") {
        request: Map<String, Any?>,
        promise: Promise,
      ->
      // This must remain before parsing the opaque session id or fresh
      // preflight. A release build has no EIP-5792 signing authority.
      if (!AndroidBuildCapabilities.walletCallSigningEnabled) {
        promise.reject("E_WALLET_CALL_UNAVAILABLE", "Wallet-call signing is not enabled in this build.", null)
      } else if (secureOperationBusy()) {
        promise.reject("E_WALLET_CALL_UNAVAILABLE", "Wallet-call signing is unavailable.", null)
      } else {
        val sessionId = request["sessionId"] as? String
        val callIndex = (request["callIndex"] as? Number)?.toInt()
        @Suppress("UNCHECKED_CAST") val raw = request["request"] as? Map<String, Any?>
        val active = coordinator
        val parsed = raw?.let { AndroidContractCallRequestParser.parse(it, System.currentTimeMillis()) }
        val native = raw?.let { AndroidNativeTransferRequestParser.parse(it, System.currentTimeMillis()) }
        if (sessionId == null || callIndex == null || active == null || (parsed == null && native == null)) {
          parsed?.clear(); promise.reject("E_WALLET_CALL_UNAVAILABLE", "Wallet-call signing is unavailable.", null)
          native?.clear()
        } else if (parsed != null) when (val analyzed = AndroidContractCallAnalyzer.analyze(parsed)) {
          is AndroidContractCallAnalysisResult.Failed -> { parsed.clear(); promise.reject("E_WALLET_CALL_UNAVAILABLE", "Wallet-call signing is unavailable.", null) }
          is AndroidContractCallAnalysisResult.Ready -> {
            val activity = appContext.currentActivity as? FragmentActivity
            if (activity == null) { parsed.clear(); AndroidContractCallAnalyzer.clear(analyzed.analysis); promise.resolve(mapOf("outcome" to "interrupted", "identity" to parsed.operationId)) }
            else {
              lateinit var flow: AndroidWalletCallSignNextController
              flow = AndroidWalletCallSignNextController(
                activity,
                active,
                walletCallSessions,
                sessionId,
                callIndex,
                parsed,
                analyzed.analysis,
                {
                  parsed.admittedSigner() == vaultSnapshots.current().selectedSigner &&
                    parsed.selectedChainAuthority() == vaultSnapshots.current().selectedChainAuthority
                },
                promise,
              ) {
                if (walletCallSigningFlow === flow) walletCallSigningFlow = null
              }
              walletCallSigningFlow = flow
              flow.start()
            }
          }
        } else if (native != null) when (val analyzed = AndroidNativeTransferAnalyzer.analyze(native)) {
          is AndroidNativeTransferAnalysisResult.Failed -> { native.clear(); promise.reject("E_WALLET_CALL_UNAVAILABLE", "Wallet-call signing is unavailable.", null) }
          is AndroidNativeTransferAnalysisResult.Ready -> {
            val activity = appContext.currentActivity as? FragmentActivity
            if (activity == null) { native.clear(); AndroidNativeTransferAnalyzer.clear(analyzed.analysis); promise.resolve(mapOf("outcome" to "interrupted", "identity" to native.operationId)) }
            else {
              lateinit var flow: AndroidWalletCallNativeTransferSignNextController
              flow = AndroidWalletCallNativeTransferSignNextController(
                activity,
                active,
                walletCallSessions,
                sessionId,
                callIndex,
                native,
                analyzed.analysis,
                {
                  native.admittedSigner() == vaultSnapshots.current().selectedSigner &&
                    AndroidSelectedChainAuthority(native.chain.id, native.configFingerprint) == vaultSnapshots.current().selectedChainAuthority
                },
                promise,
              ) {
                if (walletCallSigningFlow === flow) walletCallSigningFlow = null
              }
              walletCallSigningFlow = flow
              flow.start()
            }
          }
        }
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("cancelWalletCallSessionAsync") { sessionId: String, promise: Promise ->
      walletCallSigningFlow?.cancelForSession(sessionId)
      walletCallSessions.cancel(sessionId)
      // Cancellation intentionally remains idempotent and non-authorizing.
      promise.resolve(null)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("presentErc20TransferSigningFlowAsync") {
        request: Map<String, Any?>,
        promise: Promise,
      ->
      // Independent literal-false gate. It precedes parsing, review, outbox, auth, and signing.
      if (AndroidErc20TransferLaunchGate.rejectsBeforeParse()) {
        promise.reject(
          "E_ERC20_TRANSFER_UNAVAILABLE",
          "Token transfer signing is unavailable in this build.",
          null,
        )
      } else {
        val activeCoordinator = coordinator
        val activity = appContext.currentActivity as? FragmentActivity
        when {
          activeCoordinator == null || activity == null -> promise.reject(
            "E_ERC20_TRANSFER_UNAVAILABLE", "Token transfer review is unavailable.", null,
          )
          secureOperationBusy() -> promise.reject(
            "E_ERC20_TRANSFER_BUSY", "A secure wallet operation is already in progress.", null,
          )
          else -> {
            val parsed = AndroidErc20TransferRequestParser.parse(request - "addressSafety", System.currentTimeMillis())
            val snapshot = vaultSnapshots.current()
            if (parsed == null) {
              promise.reject(
                "E_ERC20_TRANSFER_REQUEST",
                "The token transfer request could not be read.",
                null,
              )
            } else if (!AndroidContractCallAdditionalFee.hasCurrentQuote(parsed.additionalFee) ||
              parsed.admittedSigner() != snapshot.selectedSigner ||
              parsed.selectedChainAuthority() != snapshot.selectedChainAuthority
            ) {
              parsed.clear()
              promise.reject(
                "E_ERC20_TRANSFER_AUTHORITY",
                "The selected account or network changed before review.",
                null,
              )
            } else if (parsed.feeEdit != null && !AndroidBuildCapabilities.eip1559FeeEditEnabled) {
              parsed.clear()
              promise.reject(
                "E_ERC20_TRANSFER_FEE_POLICY",
                "User fee editing is unavailable in this build.",
                null,
              )
            } else {
              // The review controller wipes its request-owned byte arrays when it reaches a
              // terminal state. Keep the public admission identities separately so the final
              // post-sign check cannot be invalidated by that secure cleanup.
              val authority = parsed.captureAuthority()
              val admissionIsCurrent = {
                vaultSnapshots.current() === snapshot &&
                  AndroidChainSigningProfiles.isCurrent(parsed.chain, "erc20-transfer") &&
                  authority.matches(snapshot.selectedSigner, snapshot.selectedChainAuthority)
              }
              val reviewController = AndroidErc20TransferReviewController(parsed, admissionIsCurrent)
              val facts = reviewController.review(System.currentTimeMillis())
              if (facts == null) {
                promise.reject(
                  "E_ERC20_TRANSFER_ANALYSIS",
                  "The token transfer did not match its final checks.",
                  null,
                )
              } else {
                AndroidErc20TransferSigningFlowController(
                  activity,
                  activeCoordinator,
                  parsed,
                  facts,
                  reviewController,
                  parsed.signer.vaultId in snapshot.pendingBackupVaultIds,
                  admissionIsCurrent,
                  promise,
                  AndroidAddressSafety.parse(request["addressSafety"]),
                ) { signingFlow = null }.also {
                  signingFlow = it
                  it.present()
                }
              }
            }
          }
        }
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("cancelErc20TransferSigningFlowAsync") { operationId: String, promise: Promise ->
      (signingFlow as? AndroidErc20TransferSigningFlowController)?.cancelForApplication(operationId)
      promise.resolve(null)
    }.runOnQueue(Queues.MAIN)
  }

  private companion object {
    const val DELETE_AUTHORIZATION_TTL_MILLIS = 60_000L
  }

  private fun clearAdmissionSnapshots(reconciliationEpoch: Long? = null) {
    if (reconciliationEpoch == null) {
      vaultSnapshots.clear()
    } else {
      vaultSnapshots.clearIfCurrent(reconciliationEpoch)
    }
  }

  private fun enterBackgroundAndClearAdmissionSnapshots() {
    vaultSnapshots.enterBackground()
  }

  private fun signingProfilesState(): Map<String, Any> = mapOf(
    "canImport" to (signedChainProfiles?.canImport == true),
    "profiles" to AndroidChainSigningProfiles.imported().map { it.toWire() },
  )

  /** Every secure presenter is main-queue-owned and mutually exclusive. */
  private fun secureOperationBusy(): Boolean =
    secretFlow != null ||
      seedChildDerivation != null ||
      signingFlow != null ||
      walletCallReview != null ||
      walletCallSigningFlow != null ||
      activeDeleteAuthorization() != null

  private fun activeDeleteAuthorization(): AuthorizedVaultDeletion? {
    val authorization = authorizedVaultDeletion ?: return null
    if (!authorization.isExpired()) return authorization
    authorizedVaultDeletion = null
    return null
  }

  private fun interruptWalletCallSigningFlow() {
    walletCallSigningFlow?.interruptForLifecycle()
    walletCallSigningFlow = null
  }

  private fun authorizeVaultDeletion(vaultId: String) {
    // The record is memory-only, exact-vault-bound, short lived, cleared on lifecycle lock, and
    // consumed before the irreversible call. It is never a JavaScript-supplied auth token.
    authorizedVaultDeletion = AuthorizedVaultDeletion(vaultId, SystemClock.elapsedRealtime())
  }

  private fun clearDeleteAuthorization() {
    authorizedVaultDeletion = null
  }

  private fun parseReconciliationRequest(
    request: Map<String, Any?>,
  ): AndroidVaultAdmissionInventory = AndroidVaultAdmissionPolicy.parse(request)

  private fun seedChildDerivationAdmission(snapshot: VaultSnapshot): AndroidSeedChildDerivationAdmission =
    AndroidSeedChildDerivationAdmission(
      snapshot.admittedVaultKinds,
      snapshot.deletingVaultIds,
      snapshot.admittedSigners.mapNotNull { signer ->
        signer.derivationPath?.let { signer.vaultId to it }
      }.toSet(),
    )

  private data class VaultSnapshot(
    val reconciled: Boolean = false,
    val recoverableVaultIds: Set<String> = emptySet(),
    val admittedVaultKinds: Map<String, String> = emptyMap(),
    val admittedSigners: Set<AndroidAdmittedSigner> = emptySet(),
    val selectedSigner: AndroidAdmittedSigner? = null,
    val pendingBackupVaultIds: Set<String> = emptySet(),
    val deletingVaultIds: Set<String> = emptySet(),
    val occupiedAddresses: Set<String> = emptySet(),
    val selectedChainAuthority: AndroidSelectedChainAuthority? = null,
  )

  private data class AuthorizedVaultDeletion(
    val vaultId: String,
    val authorizedAtElapsedRealtimeMillis: Long,
  ) {
    fun isExpired(): Boolean =
      SystemClock.elapsedRealtime() - authorizedAtElapsedRealtimeMillis !in
        0..DELETE_AUTHORIZATION_TTL_MILLIS
  }
}
