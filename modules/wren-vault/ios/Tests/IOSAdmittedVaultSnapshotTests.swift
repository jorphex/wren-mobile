import Foundation
import XCTest

@testable import WrenVault

final class IOSAdmittedVaultSnapshotTests: XCTestCase {
  func testAllowsMultipleDistinctSeedAccountsForOneVault() throws {
    let snapshot = try XCTUnwrap(
      IOSAdmittedVaultSnapshot.parse(snapshot([
        seedRecord(addressSuffix: "22", path: "m/44'/60'/0'/0/7"),
        seedRecord(addressSuffix: "11", path: "m/44'/60'/0'/0/0"),
      ]))
    )

    XCTAssertEqual(snapshot.vaultTypes, [vaultId: "seed"])
    XCTAssertEqual(snapshot.signers.count, 2)
    XCTAssertEqual(snapshot.selectedSigner?.address, address(suffix: "22"))
    XCTAssertEqual(snapshot.records.map(\.derivationPath), [
      "m/44'/60'/0'/0/0",
      "m/44'/60'/0'/0/7",
    ])
    XCTAssertTrue(
      snapshot.containsSigner(
        vaultId: vaultId,
        accountType: "seed",
        address: address(suffix: "22"),
        derivationPath: "m/44'/60'/0'/0/7"
      )
    )
  }

  func testDoesNotAdmitForgedChildTuple() throws {
    let snapshot = try XCTUnwrap(
      IOSAdmittedVaultSnapshot.parse(snapshot([
        seedRecord(addressSuffix: "11", path: "m/44'/60'/0'/0/0"),
      ]))
    )

    XCTAssertFalse(
      snapshot.containsSigner(
        vaultId: vaultId,
        accountType: "seed",
        address: address(suffix: "11"),
        derivationPath: "m/44'/60'/0'/0/7"
      )
    )
    XCTAssertFalse(
      snapshot.containsSigner(
        vaultId: vaultId,
        accountType: "seed",
        address: address(suffix: "22"),
        derivationPath: "m/44'/60'/0'/0/0"
      )
    )
  }

  func testRejectsDuplicateAndConflictingRecords() {
    let seed = seedRecord(addressSuffix: "11", path: "m/44'/60'/0'/0/0")
    XCTAssertNil(IOSAdmittedVaultSnapshot.parse(snapshot([seed, seed])))
    XCTAssertNil(
      IOSAdmittedVaultSnapshot.parse(snapshot([
        seed,
        seedRecord(addressSuffix: "22", path: "m/44'/60'/0'/0/0"),
      ]))
    )
    XCTAssertNil(
      IOSAdmittedVaultSnapshot.parse(snapshot([
        seed,
        seedRecord(addressSuffix: "11", path: "m/44'/60'/0'/0/7"),
      ]))
    )
    XCTAssertNil(
      IOSAdmittedVaultSnapshot.parse(snapshot([
        seed,
        privateKeyRecord(addressSuffix: "22"),
      ]))
    )
    XCTAssertNil(
      IOSAdmittedVaultSnapshot.parse(snapshot([
        privateKeyRecord(addressSuffix: "11"),
        privateKeyRecord(addressSuffix: "22"),
      ]))
    )
  }

  func testSelectedSignerMustBeExactButMayBeNullForWatchSelection() throws {
    let first = seedRecord(addressSuffix: "11", path: "m/44'/60'/0'/0/0")
    let second = seedRecord(addressSuffix: "22", path: "m/44'/60'/0'/0/7")

    let selectedSecond = try XCTUnwrap(
      IOSAdmittedVaultSnapshot.parse(snapshot([first, second], selected: second))
    )
    XCTAssertEqual(selectedSecond.selectedSigner?.address, address(suffix: "22"))
    XCTAssertNil(
      try XCTUnwrap(
        IOSAdmittedVaultSnapshot.parse(snapshot(
          [first, second], selected: nil, selectFirstByDefault: false
        ))
      ).selectedSigner
    )
    XCTAssertNil(
      IOSAdmittedVaultSnapshot.parse(snapshot(
        [first, second],
        selected: seedRecord(addressSuffix: "33", path: "m/44'/60'/0'/0/9")
      ))
    )
  }

  func testRejectsNonexactOrNoncanonicalAccountMetadata() {
    var extra = seedRecord(addressSuffix: "11", path: "m/44'/60'/0'/0/0")
    extra["extra"] = true
    XCTAssertNil(IOSAdmittedVaultSnapshot.parse(snapshot([extra])))

    var uppercaseAddress = seedRecord(addressSuffix: "11", path: "m/44'/60'/0'/0/0")
    uppercaseAddress["address"] = "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    XCTAssertNil(IOSAdmittedVaultSnapshot.parse(snapshot([uppercaseAddress])))

    var seedWithoutPath = seedRecord(addressSuffix: "11", path: "m/44'/60'/0'/0/0")
    seedWithoutPath["derivationPath"] = NSNull()
    XCTAssertNil(IOSAdmittedVaultSnapshot.parse(snapshot([seedWithoutPath])))

    var privateKeyWithPath = privateKeyRecord(addressSuffix: "11")
    privateKeyWithPath["derivationPath"] = "m/44'/60'/0'/0/0"
    XCTAssertNil(IOSAdmittedVaultSnapshot.parse(snapshot([privateKeyWithPath])))
  }

  func testPreservesDeletingVaultWithoutOperationalAuthority() throws {
    let deletingVaultId = "55555555555555555555555555555555"
    let parsed = try XCTUnwrap(
      IOSAdmittedVaultSnapshot.parse(
        snapshot([], preserved: [deletingVaultId], deleting: [deletingVaultId])
      )
    )

    XCTAssertEqual(parsed.preservedVaultIds, Set([deletingVaultId]))
    XCTAssertEqual(parsed.deletingVaultIds, Set([deletingVaultId]))
    XCTAssertTrue(parsed.signers.isEmpty)
    XCTAssertTrue(parsed.vaultTypes.isEmpty)
  }

  func testRejectsNoncanonicalAndInconsistentReconciliationViews() {
    let deletingVaultId = "55555555555555555555555555555555"
    let signer = seedRecord(addressSuffix: "11", path: "m/44'/60'/0'/0/0")
    XCTAssertNotNil(IOSAdmittedVaultSnapshot.parse(
      snapshot([signer], preserved: [deletingVaultId, vaultId])
    ))
    XCTAssertNil(
      IOSAdmittedVaultSnapshot.parse(
        snapshot([signer], deleting: [vaultId])
      )
    )
    XCTAssertNil(IOSAdmittedVaultSnapshot.parse(snapshot([signer], preserved: [vaultId, vaultId])))
    XCTAssertNotNil(IOSAdmittedVaultSnapshot.parse(snapshot([], preserved: [vaultId])))
    XCTAssertNotNil(IOSAdmittedVaultSnapshot.parse(snapshot([], preserved: [deletingVaultId], deleting: [])))
    var missingManagedVault = snapshot([signer])
    missingManagedVault["managedVaults"] = []
    XCTAssertNil(IOSAdmittedVaultSnapshot.parse(missingManagedVault))
    var mismatchedManagedSigner = snapshot([signer])
    var managed = mismatchedManagedSigner["managedVaults"] as! [[String: Any]]
    managed[0]["admittedSigners"] = []
    mismatchedManagedSigner["managedVaults"] = managed
    XCTAssertNil(IOSAdmittedVaultSnapshot.parse(mismatchedManagedSigner))
    var omittedOccupiedSigner = snapshot([signer])
    omittedOccupiedSigner["occupiedAddresses"] = []
    XCTAssertNil(IOSAdmittedVaultSnapshot.parse(omittedOccupiedSigner))
    var noncanonicalOccupied = snapshot([signer])
    noncanonicalOccupied["occupiedAddresses"] = [address(suffix: "22"), address(suffix: "11")]
    XCTAssertNil(IOSAdmittedVaultSnapshot.parse(noncanonicalOccupied))
    XCTAssertNil(IOSAdmittedVaultSnapshot.parse(snapshot([
      seedRecord(addressSuffix: "11", path: "m/44'/60'/0'/0/100"),
    ])))
    var extra = snapshot([signer])
    extra["unexpected"] = true
    XCTAssertNil(IOSAdmittedVaultSnapshot.parse(extra))

    for authority in [
      ["chainId": "eip155:0", "configFingerprint": "0x" + String(repeating: "1", count: 64)],
      ["chainId": "eip155:01", "configFingerprint": "0x" + String(repeating: "1", count: 64)],
      ["chainId": "eip155:1", "configFingerprint": "0x" + String(repeating: "A", count: 64)],
    ] {
      var invalidAuthority = snapshot([signer])
      invalidAuthority["selectedChainAuthority"] = authority
      XCTAssertNil(IOSAdmittedVaultSnapshot.parse(invalidAuthority))
    }
  }

  func testDeleteRequestIsPublicOnlyAndExact() throws {
    let parsed = try IOSSecretFlowRequest(record: ["kind": "deleteVault", "vaultId": vaultId])
    guard case .deleteVault(let parsedVaultId) = parsed else {
      return XCTFail("expected delete vault request")
    }
    XCTAssertEqual(parsedVaultId, vaultId)
    XCTAssertThrowsError(
      try IOSSecretFlowRequest(record: ["kind": "deleteVault", "vaultId": vaultId, "extra": true])
    )
    XCTAssertThrowsError(
      try IOSSecretFlowRequest(record: ["kind": "deleteVault", "vaultId": vaultId.uppercased()])
    )
  }

  func testCreatePrivateKeyRequestIsPublicOnlyAndExact() throws {
    let parsed = try IOSSecretFlowRequest(record: ["kind": "createPrivateKey"])
    guard case .createPrivateKey = parsed else {
      return XCTFail("expected create private key request")
    }
    XCTAssertThrowsError(
      try IOSSecretFlowRequest(record: ["kind": "createPrivateKey", "privateKey": "secret"])
    )
    XCTAssertThrowsError(
      try IOSSecretFlowRequest(record: ["kind": "createPrivateKey", "extra": true])
    )
  }

  func testImportKeystoreRequestIsPublicOnlyAndExact() throws {
    let parsed = try IOSSecretFlowRequest(record: ["kind": "importKeystore"])
    guard case .importKeystore = parsed else {
      return XCTFail("expected keystore import request")
    }
    XCTAssertThrowsError(
      try IOSSecretFlowRequest(record: ["kind": "importKeystore", "url": "file:///secret"])
    )
    XCTAssertThrowsError(
      try IOSSecretFlowRequest(record: ["kind": "importKeystore", "password": "secret"])
    )
  }

  private func snapshot(
    _ records: [[String: Any]],
    preserved: [String]? = nil,
    deleting: [String] = [],
    selected: [String: Any]? = nil,
    selectFirstByDefault: Bool = true
  ) -> [String: Any] {
    let selectedValue: Any
    if let selected {
      selectedValue = selected
    } else if selectFirstByDefault, let first = records.first {
      selectedValue = first
    } else {
      selectedValue = NSNull()
    }
    return [
      "managedVaults": managedVaults(records: records, preserved: preserved, deleting: deleting),
      "operationalSigners": records,
      "selectedSigner": selectedValue,
      "preservedVaultIds": preserved ?? Array(Set(records.compactMap { $0["vaultId"] as? String })).sorted(),
      "deletingVaultIds": deleting,
      "occupiedAddresses": Array(Set(records.compactMap { $0["address"] as? String })).sorted(),
      "selectedChainAuthority": [
        "chainId": "eip155:1",
        "configFingerprint": "0x" + String(repeating: "1", count: 64),
      ],
    ]
  }

  private func managedVaults(
    records: [[String: Any]],
    preserved: [String]?,
    deleting: [String]
  ) -> [[String: Any]] {
    let vaultIds = preserved ?? Array(Set(records.compactMap { $0["vaultId"] as? String })).sorted()
    return vaultIds.map { vaultId in
      let admitted = records.filter { $0["vaultId"] as? String == vaultId }
      let accountType = admitted.first?["accountType"] as? String ?? "seed"
      return [
        "vaultId": vaultId,
        "accountType": accountType,
        "deleting": deleting.contains(vaultId),
        "admittedSigners": deleting.contains(vaultId) ? [] : admitted,
      ]
    }
  }

  private func seedRecord(addressSuffix: String, path: String) -> [String: Any] {
    [
      "vaultId": vaultId,
      "accountType": "seed",
      "address": address(suffix: addressSuffix),
      "derivationPath": path,
    ]
  }

  private func privateKeyRecord(addressSuffix: String) -> [String: Any] {
    [
      "vaultId": vaultId,
      "accountType": "private-key",
      "address": address(suffix: addressSuffix),
      "derivationPath": NSNull(),
    ]
  }

  private func address(suffix: String) -> String {
    "0x" + String(repeating: "0", count: 40 - suffix.count) + suffix
  }

  private let vaultId = "44444444444444444444444444444444"
}

final class IOSReconciliationEpochStateTests: XCTestCase {
  func testBackgroundRevokesAnInFlightAttemptAcrossForegroundResume() throws {
    var state = IOSReconciliationEpochState()
    let staleEpoch = try XCTUnwrap(state.beginAttempt())

    state.enterBackground()
    XCTAssertFalse(state.mayPublish(epoch: staleEpoch))
    XCTAssertNil(state.beginAttempt())

    state.enterForeground()
    XCTAssertFalse(state.mayPublish(epoch: staleEpoch))
    let resumedEpoch = try XCTUnwrap(state.beginAttempt())
    XCTAssertTrue(state.mayPublish(epoch: resumedEpoch))
  }

  func testExplicitLockRevokesAndBlocksPublicationUntilItFinishes() throws {
    var state = IOSReconciliationEpochState()
    let staleEpoch = try XCTUnwrap(state.beginAttempt())

    state.beginExplicitLock()
    XCTAssertFalse(state.mayPublish(epoch: staleEpoch))
    XCTAssertNil(state.beginAttempt())

    state.finishExplicitLock()
    XCTAssertFalse(state.mayPublish(epoch: staleEpoch))
    let nextEpoch = try XCTUnwrap(state.beginAttempt())
    XCTAssertTrue(state.mayPublish(epoch: nextEpoch))
  }

  func testNewestAttemptIsTheOnlyAttemptAllowedToPublish() throws {
    var state = IOSReconciliationEpochState()
    let firstEpoch = try XCTUnwrap(state.beginAttempt())
    let secondEpoch = try XCTUnwrap(state.beginAttempt())

    XCTAssertFalse(state.mayPublish(epoch: firstEpoch))
    XCTAssertTrue(state.mayPublish(epoch: secondEpoch))
  }

  func testRepublishingEquivalentAuthorityCannotReviveAnEarlierEpoch() throws {
    var state = IOSReconciliationEpochState()
    let originalSnapshotEpoch = try XCTUnwrap(state.beginAttempt())
    let equivalentRepublishEpoch = try XCTUnwrap(state.beginAttempt())

    XCTAssertNotEqual(originalSnapshotEpoch, equivalentRepublishEpoch)
    XCTAssertFalse(state.mayPublish(epoch: originalSnapshotEpoch))
    XCTAssertTrue(state.mayPublish(epoch: equivalentRepublishEpoch))
  }
}
