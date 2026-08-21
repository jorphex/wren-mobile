package io.github.jorphex.wren.vault

import java.math.BigInteger
import kotlin.math.abs

/**
 * A separately named, literal-false production boundary.  Do not fold this into the generic
 * contract-call capability: Earn has its own qualification and product enablement decision.
 */
internal object AndroidEarnWorkflowLaunchGate {
  const val DISTRIBUTION_EARN_WORKFLOW_ENABLED = false

  /**
   * This remains an independent literal-false distribution boundary. The
   * package-suffixed qualification build is the only non-distribution path;
   * its public status is derived from the same capability.
   */
  val enabled: Boolean =
    DISTRIBUTION_EARN_WORKFLOW_ENABLED || AndroidBuildCapabilities.earnWorkflowEnabled

  /** This check deliberately precedes parsing any caller-controlled field. */
  fun rejectsBeforeParse(): Boolean = !enabled
}

/** One independently authorised Earn step.  It never represents a workflow-wide authority. */
internal data class AndroidEarnWorkflowRequest(
  val workflowId: String,
  val stepIndex: Int,
  val stepProfile: AndroidEarnWorkflowStepProfile,
  val policy: AndroidEarnWorkflowPolicyRequest,
  val authority: AndroidEarnWorkflowAuthority,
  val anchorNumber: BigInteger,
  val anchorHash: String,
  val contractCall: AndroidContractCallRequest,
) {
  fun clear() = contractCall.clear()
}

internal enum class AndroidEarnWorkflowStepProfile {
  APPROVAL_RESET,
  APPROVAL_EXACT,
  ACTION,
}

internal data class AndroidEarnWorkflowAuthority(
  val accountId: String,
  val accountAddress: String,
  val chainId: String,
  val rpcConfigFingerprint: String,
)

internal data class AndroidEarnWorkflowPolicyRequest(
  val vaultId: String,
  val variantId: String,
  val action: String,
  val stage: String,
  val amountBaseUnits: BigInteger,
)

/**
 * Strict outer-envelope parser.  The inner object deliberately stays the exact public
 * ContractCallSigningRequest parser, including its rederived configured-RPC fingerprint and
 * core-owned transaction binding.  This wrapper only admits the fixed Earn correlation fields.
 */
internal object AndroidEarnWorkflowRequestParser {
  fun parse(value: Map<String, Any?>, nowMs: Long): AndroidEarnWorkflowRequest? {
    if (value.keys != ROOT_KEYS || value["kind"] != "earnWorkflow" ||
      value["phase"] != "earn-workflow-signing-request"
    ) return null
    val workflow = record(value["workflow"], WORKFLOW_KEYS) ?: return null
    val workflowId = string(workflow["workflowId"], 39)?.takeIf(WORKFLOW_ID::matches) ?: return null
    val stepIndex = safeLong(workflow["stepIndex"] as? Number)?.takeIf { it in 0..MAX_STEP_INDEX }?.toInt()
      ?: return null
    val profile = when (workflow["stepProfile"]) {
      "approval-reset" -> AndroidEarnWorkflowStepProfile.APPROVAL_RESET
      "approval-exact" -> AndroidEarnWorkflowStepProfile.APPROVAL_EXACT
      "action" -> AndroidEarnWorkflowStepProfile.ACTION
      else -> return null
    }
    if (safeLong(workflow["policyVersion"] as? Number) != 1L) return null
    val policy = parsePolicy(record(workflow["request"], POLICY_KEYS) ?: return null) ?: return null
    val authorityRecord = record(workflow["authority"], AUTHORITY_KEYS) ?: return null
    val accountId = string(authorityRecord["accountId"], 256) ?: return null
    val accountAddress = address(authorityRecord["accountAddress"]) ?: return null
    val chainId = authorityRecord["chainId"] as? String
    val config = hash(authorityRecord["rpcConfigFingerprint"])
    if (chainId !in EARN_CHAIN_IDS || config == null) return null
    val anchor = record(workflow["anchor"], ANCHOR_KEYS) ?: return null
    val anchorNumber = decimal(anchor["number"], 20, MAX_UINT64) ?: return null
    val anchorHash = hash(anchor["hash"]) ?: return null
    val nested = record(value["contractCall"], CONTRACT_CALL_KEYS) ?: return null
    val contract = AndroidContractCallRequestParser.parseFixedEarn(nested, nowMs) ?: return null
    val accepted = contract.operationId.startsWith("txop:") &&
      contract.chain.id == chainId &&
      contract.signer.id == accountId &&
      contract.signer.address == accountAddress &&
      contract.configFingerprint == config &&
      contract.anchorNumber == anchorNumber && contract.anchorHash == anchorHash &&
      contract.value == BigInteger.ZERO
    if (!accepted) {
      contract.clear()
      return null
    }
    AndroidEarnWorkflowReviewPolicy.derive(policy, profile, accountAddress, contract) ?: run {
      contract.clear()
      return null
    }
    return AndroidEarnWorkflowRequest(
      workflowId, stepIndex, profile, policy,
      AndroidEarnWorkflowAuthority(accountId, accountAddress, chainId, config),
      anchorNumber, anchorHash, contract,
    )
  }

  private fun parsePolicy(value: Map<String, Any?>): AndroidEarnWorkflowPolicyRequest? {
    val vault = string(value["vaultId"], 64)?.takeIf { it in EARN_VAULT_IDS } ?: return null
    val variant = (value["variantId"] as? String)?.takeIf { it in setOf("direct", "unlocked", "locked", "staked") } ?: return null
    val action = (value["action"] as? String)?.takeIf { it in setOf("deposit", "withdraw", "stake", "start-cooldown", "cancel-cooldown") } ?: return null
    val stage = (value["stage"] as? String)?.takeIf {
      it in setOf("single", "redeem", "locked-unlock", "locked-unlock-redeem")
    } ?: return null
    val amount = decimal(value["amountBaseUnits"], 78, MAX_UINT256) ?: return null
    if ((action == "cancel-cooldown") != (amount == BigInteger.ZERO)) return null
    if (action != "cancel-cooldown" && amount.signum() <= 0) return null
    return AndroidEarnWorkflowPolicyRequest(vault, variant, action, stage, amount)
  }

  private fun record(value: Any?, keys: Set<String>): Map<String, Any?>? {
    val raw = value as? Map<*, *> ?: return null
    if (raw.size != keys.size || raw.keys.any { it !is String } || raw.keys != keys) return null
    @Suppress("UNCHECKED_CAST") return raw as Map<String, Any?>
  }

  private fun string(value: Any?, maximum: Int) = (value as? String)?.takeIf { it.length in 1..maximum }
  private fun hash(value: Any?) = string(value, 66)?.takeIf(HASH::matches)
  private fun address(value: Any?) = string(value, 42)?.takeIf {
    AndroidSiweReviewPolicy.isCanonicalEip55Address(it) && it.substring(2).any { char -> char != '0' }
  }
  private fun decimal(value: Any?, digits: Int, maximum: BigInteger): BigInteger? {
    val text = value as? String ?: return null
    if (text.length !in 1..digits || !DECIMAL.matches(text)) return null
    return runCatching { BigInteger(text) }.getOrNull()?.takeIf { it <= maximum }
  }
  private fun safeLong(value: Number?): Long? = when (value) {
    is Byte, is Short, is Int -> value.toLong()
    is Long -> value.takeIf { abs(it) <= MAX_SAFE }
    is Float, is Double -> value.toDouble().takeIf {
      it.isFinite() && abs(it) <= MAX_SAFE.toDouble() && it == it.toLong().toDouble()
    }?.toLong()
    else -> null
  }

  private val ROOT_KEYS = setOf("kind", "phase", "workflow", "contractCall")
  private val WORKFLOW_KEYS = setOf("workflowId", "stepIndex", "stepProfile", "policyVersion", "request", "authority", "anchor")
  private val POLICY_KEYS = setOf("vaultId", "variantId", "action", "stage", "amountBaseUnits")
  private val AUTHORITY_KEYS = setOf("accountId", "accountAddress", "chainId", "rpcConfigFingerprint")
  private val ANCHOR_KEYS = setOf("number", "hash")
  // This freezes the nested public shape at the boundary before delegating to its parser.
  private val CONTRACT_CALL_KEYS = setOf(
    "kind", "phase", "profile", "confirmable", "operationId", "intent", "signer", "chain",
    "transaction", "reviewEvidence", "preflightFingerprint", "configFingerprint", "observedAtMs",
    "evaluatedAtMs", "evidenceExpiresAtMs", "createdAtMs",
  )
  private val WORKFLOW_ID = Regex("earnwf:[0-9a-f]{32}")
  private val EARN_CHAIN_IDS = setOf("eip155:1", "eip155:8453", "eip155:747474")
  private val EARN_VAULT_IDS = setOf(
    "ethereum-yvusd", "ethereum-yvusds-1", "ethereum-yvweth-1", "ethereum-ybold",
    "base-yvusdc-h", "katana-yvvbusdc", "katana-yvvbeth", "katana-yvvbusdt",
  )
  private val HASH = Regex("0x[0-9a-f]{64}")
  private val DECIMAL = Regex("0|[1-9][0-9]*")
  private val MAX_UINT64 = BigInteger.ONE.shiftLeft(64).subtract(BigInteger.ONE)
  private val MAX_UINT256 = BigInteger.ONE.shiftLeft(256).subtract(BigInteger.ONE)
  private const val MAX_SAFE = 9_007_199_254_740_991L
  private const val MAX_STEP_INDEX = 2L
}

/** Exact, native-owned copy for the dedicated review; it never renders a caller-provided label. */
internal object AndroidEarnWorkflowReviewPolicy {
  data class Review(
    val title: String,
    val amount: String,
    val vaultName: String,
    val variantName: String,
    val networkName: String,
    val symbol: String,
    val decimals: Int,
    val targetRole: String,
    val warnings: List<String>,
  )

  fun review(request: AndroidEarnWorkflowRequest, pendingBackup: Boolean): Review? {
    val derived = derive(request.policy, request.stepProfile, request.authority.accountAddress, request.contractCall) ?: return null
    val warnings = buildList {
      add("This is one independent Earn step. It does not authorize any later step, and a partial workflow may need separate recovery.")
      when (request.stepProfile) {
        AndroidEarnWorkflowStepProfile.APPROVAL_RESET -> add("This approval reset sets the existing allowance to zero. Wren must observe zero again before an exact approval can be prepared.")
        AndroidEarnWorkflowStepProfile.APPROVAL_EXACT -> add("This approval is limited to the exact amount shown. It is not a standing or unlimited approval.")
        AndroidEarnWorkflowStepProfile.ACTION -> Unit
      }
      add("This is a smart-contract interaction. Wren cannot guarantee execution or the contract outcome.")
      if (request.policy.action == "start-cooldown") add("Starting cooldown changes the withdrawal timing. Read the vault terms before continuing.")
      if (request.contractCall.additionalFee is AndroidContractCallAdditionalFee.OpStack) {
        add("Base includes the exact additional L1 data fee shown. It is included in the maximum network cost and balance after maximum.")
      } else {
        add("This fixed Earn route has no separate L1 data fee; the additional fee is exactly zero.")
      }
      add("Configured-RPC observations are advisory. They can change before this transaction executes.")
      add("Signing returns only this step's raw transaction. Wren does not submit it or authorize a later step from this review.")
      if (pendingBackup) add("This wallet backup has not been verified.")
    }
    return derived.copy(warnings = warnings)
  }

  /**
   * Fixed multi-chain catalog and ABI admission.  This is intentionally duplicated rather than
   * trusting display facts from JS: every target, selector, receiver, spender, amount and the
   * yBOLD maxLoss=0 word is reconstructed before a review can exist.
   */
  fun derive(
    policy: AndroidEarnWorkflowPolicyRequest,
    profile: AndroidEarnWorkflowStepProfile,
    owner: String,
    call: AndroidContractCallRequest,
  ): Review? {
    val vault = VAULTS[policy.vaultId] ?: return null
    val variant = vault.variants[policy.variantId] ?: return null
    val expected = expectedCall(vault, variant, policy, profile, owner) ?: return null
    if (call.destinationAddress != expected.target || call.calldataHex != expected.data || call.value != BigInteger.ZERO ||
      call.chain.id != vault.chainId || call.signer.address != owner
    ) return null
    return Review(
      "Review Earn: ${expected.title}", expected.amount, vault.displayName, variant.name,
      vault.networkName, expected.symbol, expected.decimals, expected.targetRole, emptyList(),
    )
  }

  private data class Expected(val target: String, val data: String, val title: String, val amount: String, val symbol: String, val decimals: Int, val targetRole: String)
  private data class Vault(
    val name: String,
    val displayName: String,
    val chainId: String,
    val networkName: String,
    val root: String,
    val asset: Token,
    val variants: Map<String, Variant>,
    val zap: String? = null,
  )
  private data class Variant(val name: String, val address: String, val symbol: String, val decimals: Int, val asset: Token)
  private data class Token(val address: String, val symbol: String, val decimals: Int)

  private fun expectedCall(vault: Vault, variant: Variant, p: AndroidEarnWorkflowPolicyRequest, profile: AndroidEarnWorkflowStepProfile, owner: String): Expected? {
    val action = p.action
    val amount = p.amountBaseUnits
    fun outcome(target: String, data: String, title: String, symbol: String, decimals: Int, raw: BigInteger = amount) =
      Expected(target, data, title, if (action == "cancel-cooldown" || profile == AndroidEarnWorkflowStepProfile.APPROVAL_RESET) "No token amount moves; allowance/cooldown state changes." else "${format(raw, decimals)} $symbol · $raw raw base units", symbol, decimals, role(vault, variant, target))
    val base: Triple<String, String, Token>? = when {
      vault.name == "yvUSD" && p.variantId == "unlocked" && p.stage == "single" && action == "deposit" -> Triple(vault.root, two("6e553f65", amount, owner), vault.asset)
      vault.name == "yvUSD" && p.variantId == "unlocked" && p.stage == "single" && action == "withdraw" -> Triple(vault.root, three("b460af94", amount, owner, owner), variant.asset)
      vault.name == "yvUSD" && p.variantId == "unlocked" && p.stage == "redeem" && action == "withdraw" -> Triple(vault.root, three("ba087652", amount, owner, owner), Token(variant.address, variant.symbol, variant.decimals))
      vault.name == "yvUSD" && p.variantId == "locked" && p.stage == "single" && action == "deposit" -> Triple(requireNotNull(vault.zap), two("dabeaecf", amount, owner), vault.asset)
      vault.name == "yvUSD" && p.variantId == "locked" && p.stage == "single" && action == "start-cooldown" -> Triple(variant.address, one("672e1fd8", amount), variant.asset)
      vault.name == "yvUSD" && p.variantId == "locked" && p.stage == "single" && action == "cancel-cooldown" -> Triple(variant.address, "0x7674e44e", variant.asset)
      vault.name == "yvUSD" && p.variantId == "locked" && p.stage == "locked-unlock" && action == "withdraw" -> Triple(variant.address, three("b460af94", amount, owner, owner), variant.asset)
      vault.name == "yvUSD" && p.variantId == "locked" && p.stage == "locked-unlock-redeem" && action == "withdraw" -> Triple(variant.address, three("ba087652", amount, owner, owner), Token(variant.address, variant.symbol, variant.decimals))
      vault.name == "Staked yBOLD" && p.variantId == "direct" && p.stage == "single" && action == "stake" -> Triple(requireNotNull(vault.variants["staked"]).address, two("6e553f65", amount, owner), Token(variant.address, variant.symbol, variant.decimals))
      vault.name == "Staked yBOLD" && p.variantId == "staked" && p.stage == "single" && action == "deposit" -> Triple(requireNotNull(vault.zap), two("dabeaecf", amount, owner), vault.asset)
      vault.name == "Staked yBOLD" && p.variantId == "staked" && p.stage == "single" && action == "withdraw" -> Triple(requireNotNull(vault.zap), three("77960e39", amount, owner, "0"), Token(variant.address, variant.symbol, variant.decimals))
      vault.name != "yvUSD" && vault.name != "Staked yBOLD" && p.variantId == "direct" && p.stage == "single" && action == "deposit" -> Triple(variant.address, two("6e553f65", amount, owner), variant.asset)
      vault.name != "yvUSD" && vault.name != "Staked yBOLD" && p.variantId == "direct" && p.stage == "single" && action == "withdraw" -> Triple(variant.address, three("b460af94", amount, owner, owner), variant.asset)
      vault.name != "yvUSD" && vault.name != "Staked yBOLD" && p.variantId == "direct" && p.stage == "redeem" && action == "withdraw" -> Triple(variant.address, three("ba087652", amount, owner, owner), Token(variant.address, variant.symbol, variant.decimals))
      else -> null
    }
    if (base == null) return null
    val (actionTarget, actionData, actionToken) = base
    if (profile == AndroidEarnWorkflowStepProfile.ACTION) {
      val unit = if (action == "deposit" || action == "withdraw") actionToken else Token(variant.address, variant.symbol, variant.decimals)
      return outcome(actionTarget, actionData, actionLabel(action), unit.symbol, unit.decimals)
    }
    val approval = when {
      vault.name == "yvUSD" && p.variantId == "locked" && action == "deposit" -> vault.asset to requireNotNull(vault.zap)
      vault.name == "Staked yBOLD" && p.variantId == "direct" && action == "stake" -> Token(vault.root, "yBOLD", 18) to requireNotNull(vault.variants["staked"]).address
      vault.name == "Staked yBOLD" && p.variantId == "staked" && action == "deposit" -> vault.asset to requireNotNull(vault.zap)
      vault.name == "Staked yBOLD" && p.variantId == "staked" && action == "withdraw" -> Token(variant.address, variant.symbol, variant.decimals) to requireNotNull(vault.zap)
      action == "deposit" -> variant.asset to actionTarget
      else -> null
    } ?: return null
    val approvalAmount = if (profile == AndroidEarnWorkflowStepProfile.APPROVAL_RESET) BigInteger.ZERO else amount
    val approvalData = approve(approval.second, approvalAmount)
    return outcome(approval.first.address, approvalData, if (profile == AndroidEarnWorkflowStepProfile.APPROVAL_RESET) "Reset allowance" else "Approve exact allowance", approval.first.symbol, approval.first.decimals, approvalAmount)
  }

  private fun one(selector: String, amount: BigInteger) = "0x$selector${word(amount)}"
  private fun actionLabel(action: String) = when (action) {
    "deposit" -> "Deposit"; "withdraw" -> "Withdraw"; "stake" -> "Stake"
    "start-cooldown" -> "Start cooldown"; "cancel-cooldown" -> "Cancel cooldown"
    else -> action
  }
  private fun two(selector: String, amount: BigInteger, address: String) = "0x$selector${word(amount)}${address.substring(2).lowercase().padStart(64, '0')}"
  private fun approve(spender: String, amount: BigInteger) = "0x095ea7b3${addressWord(spender)}${word(amount)}"
  private fun three(selector: String, amount: BigInteger, first: String, second: String) = "0x$selector${word(amount)}${addressWord(first)}${if (second == "0") word(BigInteger.ZERO) else addressWord(second)}"
  private fun addressWord(value: String) = value.substring(2).lowercase().padStart(64, '0')
  private fun word(value: BigInteger) = value.toString(16).padStart(64, '0')
  private fun format(value: BigInteger, decimals: Int): String {
    val scale = BigInteger.TEN.pow(decimals); val whole = value.divide(scale); val fraction = value.remainder(scale).toString().padStart(decimals, '0').trimEnd('0')
    return if (fraction.isEmpty()) whole.toString() else "$whole.$fraction"
  }
  private fun role(vault: Vault, variant: Variant, target: String) = when (target) {
    vault.asset.address -> "asset-token"
    vault.root -> "vault"
    variant.address -> if (variant.address == vault.root) "vault" else "companion"
    in vault.variants.values.map { it.address } -> "companion"
    vault.zap -> "periphery"
    else -> "periphery"
  }

  private val VAULTS = mapOf(
    "ethereum-yvusd" to Vault("yvUSD", "yvUSD", "eip155:1", "Ethereum", "0x696d02Db93291651ED510704c9b286841d506987", Token("0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", "USDC", 6), mapOf(
      "unlocked" to Variant("yvUSD", "0x696d02Db93291651ED510704c9b286841d506987", "yvUSD", 6, Token("0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", "USDC", 6)),
      "locked" to Variant("Locked yvUSD", "0xAaaFEa48472f77563961Cdb53291DEDfB46F9040", "Locked yvUSD", 6, Token("0x696d02Db93291651ED510704c9b286841d506987", "yvUSD", 6)),
    ), "0x7ba61c8e19414dcB8fe769a7Be63B508C8062bbA"),
    "ethereum-yvusds-1" to directVault("USDS-1 yVault", "eip155:1", "Ethereum", "0x182863131F9a4630fF9E27830d945B1413e347E8", "yvUSDS-1", "0xdC035D45d973E3EC169d2276DDab16f1e407384F", "USDS", 18),
    "ethereum-yvweth-1" to directVault("WETH-1 yVault", "eip155:1", "Ethereum", "0xc56413869c6CDf96496f2b1eF801fEDBdFA7dDB0", "yvWETH-1", "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", "WETH", 18),
    "ethereum-ybold" to Vault("Staked yBOLD", "Staked yBOLD", "eip155:1", "Ethereum", "0x9F4330700a36B29952869fac9b33f45EEdd8A3d8", Token("0x6440f144b7e50D6a8439336510312d2F54beB01D", "BOLD", 18), mapOf(
      "direct" to Variant("yBOLD", "0x9F4330700a36B29952869fac9b33f45EEdd8A3d8", "yBOLD", 18, Token("0x6440f144b7e50D6a8439336510312d2F54beB01D", "BOLD", 18)),
      "staked" to Variant("Staked yBOLD", "0x23346B04a7f55b8760E5860AA5A77383D63491cD", "ysyBOLD", 18, Token("0x9F4330700a36B29952869fac9b33f45EEdd8A3d8", "yBOLD", 18)),
    ), "0xE7099092533A3FB693Bb123cD96B8e53b4d83C58"),
    "base-yvusdc-h" to directVault("USDC Horizon yVault", "eip155:8453", "Base", "0xc3BD0A2193c8F027B82ddE3611D18589ef3f62a9", "yvUSDC-H", "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", "USDC", 6),
    "katana-yvvbusdc" to directVault("vbUSDC yVault", "eip155:747474", "Katana", "0x80c34BD3A3569E126e7055831036aa7b212cB159", "yvvbUSDC", "0x203A662b0BD271A6ed5a60EdFbd04bFce608FD36", "vbUSDC", 6),
    "katana-yvvbeth" to directVault("vbETH yVault", "eip155:747474", "Katana", "0xE007CA01894c863d7898045ed5A3B4Abf0b18f37", "yvvbETH", "0xEE7D8BCFb72bC1880D0Cf19822eB0A2e6577aB62", "vbETH", 18),
    "katana-yvvbusdt" to directVault("vbUSDT yVault", "eip155:747474", "Katana", "0x9A6bd7B6Fd5C4F87eb66356441502fc7dCdd185B", "yvvbUSDT", "0x2DCa96907fde857dd3D816880A0df407eeB2D2F2", "vbUSDT", 6),
  )

  private fun directVault(
    name: String,
    chainId: String,
    networkName: String,
    vaultAddress: String,
    vaultSymbol: String,
    assetAddress: String,
    assetSymbol: String,
    decimals: Int,
  ): Vault {
    val asset = Token(assetAddress, assetSymbol, decimals)
    return Vault(
      name, name, chainId, networkName, vaultAddress, asset,
      mapOf("direct" to Variant(name, vaultAddress, vaultSymbol, decimals, asset)),
    )
  }
}
