import CoreFoundation
import Foundation

/// Immutable outer boundary for the dormant Earn rail. The nested request is
/// deliberately the existing, fully checked contract-call request: Earn never
/// gets a generic transaction parser or a separate finalizer.
struct IOSEarnWorkflowRequest: Sendable {
  let workflowId: String
  let stepIndex: Int64
  let stepProfile: String
  let descriptor: IOSEarnWorkflowDescriptor
  let contractCall: IOSContractCallRequest

  mutating func clearBuffers() {
    contractCall.clearBuffers()
  }
}

enum IOSEarnWorkflowRequestParser {
  private static let rootKeys: Set<String> = ["kind", "phase", "workflow", "contractCall"]
  private static let workflowKeys: Set<String> = ["workflowId", "stepIndex", "stepProfile", "policyVersion", "request", "authority", "anchor"]
  private static let requestKeys: Set<String> = ["vaultId", "variantId", "action", "stage", "amountBaseUnits"]
  private static let authorityKeys: Set<String> = ["accountId", "accountAddress", "chainId", "rpcConfigFingerprint"]
  private static let anchorKeys: Set<String> = ["number", "hash"]
  private static let maxSafeInteger: Int64 = 9_007_199_254_740_991

  static func parse(_ value: [String: Any], nowMs: Int64 = IOSContractCallRequestParser.currentTimeMs) -> IOSEarnWorkflowRequest? {
    // Parse the outer grammar first and hand the exact untouched inner object
    // to the established bounded contract-call parser only after it is known
    // to be the sole permitted nested value.
    guard Set(value.keys) == rootKeys,
      value["kind"] as? String == "earnWorkflow",
      value["phase"] as? String == "earn-workflow-signing-request",
      let workflow = record(value["workflow"], keys: workflowKeys),
      let workflowRequest = record(workflow["request"], keys: requestKeys),
      let authority = record(workflow["authority"], keys: authorityKeys),
      let anchor = record(workflow["anchor"], keys: anchorKeys),
      let workflowId = workflow["workflowId"] as? String,
      workflowId.utf8.count == 39,
      matches(workflowId, "^earnwf:[0-9a-f]{32}$"),
      let stepIndex = exactSafeInteger(workflow["stepIndex"]),
      (0...2).contains(stepIndex),
      let stepProfile = workflow["stepProfile"] as? String,
      ["approval-reset", "approval-exact", "action"].contains(stepProfile),
      exactSafeInteger(workflow["policyVersion"]) == 1,
      let nested = value["contractCall"] as? [String: Any],
      var contractCall = IOSContractCallRequestParser.parse(nested, nowMs: nowMs),
      contractCall.chain.id == "eip155:1", contractCall.chain.name == "Mainnet", !contractCall.chain.testnet,
      authority["accountId"] as? String == contractCall.signer.id,
      authority["accountAddress"] as? String == contractCall.signer.address,
      authority["chainId"] as? String == contractCall.chain.id,
      authority["rpcConfigFingerprint"] as? String == contractCall.configFingerprint,
      decimalUInt64(anchor["number"]) == contractCall.anchorNumber,
      anchor["hash"] as? String == contractCall.anchorHash,
      let descriptor = IOSEarnWorkflowCatalog.validate(
        request: workflowRequest, profile: stepProfile, contractCall: contractCall
      )
    else { return nil }

    return IOSEarnWorkflowRequest(workflowId: workflowId, stepIndex: stepIndex,
      stepProfile: stepProfile, descriptor: descriptor, contractCall: contractCall)
  }

  private static func record(_ value: Any?, keys: Set<String>) -> [String: Any]? {
    guard let record = value as? [String: Any], Set(record.keys) == keys else { return nil }
    return record
  }

  private static func exactSafeInteger(_ value: Any?) -> Int64? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
    let double = number.doubleValue
    guard double.isFinite, double.rounded(.towardZero) == double,
      double >= 0, double <= Double(maxSafeInteger) else { return nil }
    return Int64(double)
  }

  private static func decimalUInt64(_ value: Any?) -> UInt64? {
    guard let text = value as? String,
      !text.isEmpty, text.utf8.count <= 20,
      text == "0" || text.first != "0",
      text.utf8.allSatisfy({ (48...57).contains($0) })
    else { return nil }
    return UInt64(text)
  }

  private static func matches(_ value: String, _ pattern: String) -> Bool {
    value.range(of: pattern, options: .regularExpression) != nil
  }

}

struct IOSEarnWorkflowDescriptor: Sendable {
  let vaultName: String
  let variantName: String
  let actionLabel: String
  let symbol: String
  let decimals: Int
  let amount: IOSUInt256
  let action: String
  let targetRole: String

  var summary: String {
    if action == "cancel-cooldown" {
      return "\(vaultName) · Cancel cooldown\nNo token amount moves in this call."
    }
    let rendered = IOSNativeTransferReviewPolicy.format(amount, decimals: decimals, symbol: symbol)
    return "\(vaultName) · \(actionLabel)\nExact amount: \(rendered)\nRaw base units: \(amount.decimal)"
  }
}

/// Fixed mainnet catalog and ABI fence for Earn. The outer request can name a
/// policy step, but it cannot select a target, selector, receiver, spender,
/// loss tolerance, display symbol, or decimal scale.
enum IOSEarnWorkflowCatalog {
  private static let yvUsd = "0x696d02Db93291651ED510704c9b286841d506987"
  private static let yvUsdAsset = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
  private static let yvUsdLocked = "0xAaaFEa48472f77563961Cdb53291DEDfB46F9040"
  private static let yvUsdZap = "0x7ba61c8e19414dcB8fe769a7Be63B508C8062bbA"
  private static let usds = "0x182863131F9a4630fF9E27830d945B1413e347E8"
  private static let usdsAsset = "0xdC035D45d973E3EC169d2276DDab16f1e407384F"
  private static let weth = "0xc56413869c6CDf96496f2b1eF801fEDBdFA7dDB0"
  private static let wethAsset = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
  private static let yBold = "0x9F4330700a36B29952869fac9b33f45EEdd8A3d8"
  private static let yBoldAsset = "0x6440f144b7e50D6a8439336510312d2F54beB01D"
  private static let yBoldStaked = "0x23346B04a7f55b8760E5860AA5A77383D63491cD"
  private static let yBoldZap = "0xE7099092533A3FB693Bb123cD96B8e53b4d83C58"

  static func validate(request: [String: Any], profile: String,
                       contractCall: IOSContractCallRequest) -> IOSEarnWorkflowDescriptor? {
    guard let vaultId = request["vaultId"] as? String,
      let variantId = request["variantId"] as? String,
      let action = request["action"] as? String,
      let stage = request["stage"] as? String,
      let amountText = request["amountBaseUnits"] as? String,
      let amount = IOSUInt256(decimal: amountText, maximumDigits: 78),
      contractCall.value == .zero
    else { return nil }

    guard let expected = expectedCall(vaultId: vaultId, variantId: variantId, action: action,
      stage: stage, amount: amount, owner: contractCall.signer.addressBytes, profile: profile),
      let target = address(expected.target), contractCall.target == target,
      contractCall.calldata == expected.data
    else { return nil }
    let variantName: String
    switch (vaultId, variantId) {
    case ("ethereum-yvusd", "locked"): variantName = "Locked yvUSD"
    case ("ethereum-yvusd", "unlocked"): variantName = "yvUSD"
    case ("ethereum-ybold", _): variantName = "Staked yBOLD"
    default: variantName = expected.name
    }
    let actionLabel: String
    if profile == "approval-reset" { actionLabel = "Reset allowance" }
    else if profile == "approval-exact" { actionLabel = "Approve exact allowance" }
    else {
      switch action {
      case "deposit": actionLabel = "Deposit"
      case "withdraw": actionLabel = "Withdraw"
      case "stake": actionLabel = "Stake"
      case "start-cooldown": actionLabel = "Start cooldown"
      case "cancel-cooldown": actionLabel = "Cancel cooldown"
      default: return nil
      }
    }
    let targetRole: String
    if [yvUsd, usds, weth, yBold].contains(expected.target) { targetRole = "vault" }
    else if [yvUsdLocked, yBoldStaked].contains(expected.target) { targetRole = "companion" }
    else if [yvUsdAsset, usdsAsset, wethAsset, yBoldAsset].contains(expected.target) { targetRole = "asset-token" }
    else { targetRole = "periphery" }
    return IOSEarnWorkflowDescriptor(vaultName: expected.name, variantName: variantName,
      actionLabel: actionLabel, symbol: expected.symbol, decimals: expected.decimals,
      amount: amount, action: action, targetRole: targetRole)
  }

  static func expectedCall(vaultId: String, variantId: String, action: String, stage: String,
                           amount: IOSUInt256, owner: Data, profile: String) -> (target: String, data: Data, name: String, symbol: String, decimals: Int)? {
    let expected: (target: String, data: Data, name: String, symbol: String, decimals: Int)?
    switch vaultId {
    case "ethereum-yvusds-1":
      expected = direct(vault: usds, asset: usdsAsset, name: "USDS-1 yVault", symbol: "USDS", decimals: 18,
        variant: variantId, action: action, stage: stage, amount: amount, owner: owner, profile: profile)
    case "ethereum-yvweth-1":
      expected = direct(vault: weth, asset: wethAsset, name: "WETH-1 yVault", symbol: "WETH", decimals: 18,
        variant: variantId, action: action, stage: stage, amount: amount, owner: owner, profile: profile)
    case "ethereum-yvusd":
      expected = yvUsdStep(variant: variantId, action: action, stage: stage, amount: amount, owner: owner, profile: profile)
    case "ethereum-ybold":
      expected = yBoldStep(variant: variantId, action: action, stage: stage, amount: amount, owner: owner, profile: profile)
    default: expected = nil
    }
    return expected
  }

  private static func direct(vault: String, asset: String, name: String, symbol: String, decimals: Int,
                             variant: String, action: String, stage: String, amount: IOSUInt256,
                             owner: Data, profile: String) -> (target: String, data: Data, name: String, symbol: String, decimals: Int)? {
    guard variant == "direct", stage == "single", ["deposit", "withdraw"].contains(action) else { return nil }
    guard profile == "action" || action == "deposit" else { return nil }
    let call: Data
    switch profile {
    case "approval-reset": call = abi("approve(address,uint256)", [word(address(vault)!), word(.zero)])
    case "approval-exact": call = abi("approve(address,uint256)", [word(address(vault)!), word(amount)])
    case "action":
      call = action == "deposit" ? abi("deposit(uint256,address)", [word(amount), word(owner)]) :
        abi("withdraw(uint256,address,address)", [word(amount), word(owner), word(owner)])
    default: return nil
    }
    let target = profile == "action" ? vault : asset
    return (target, call, name, symbol, decimals)
  }

  private static func yvUsdStep(variant: String, action: String, stage: String, amount: IOSUInt256,
                                owner: Data, profile: String) -> (target: String, data: Data, name: String, symbol: String, decimals: Int)? {
    let base: (target: String, data: Data, approvalToken: String?, spender: String?, symbol: String, decimals: Int)?
    if variant == "unlocked", stage == "single", ["deposit", "withdraw"].contains(action) {
      base = (yvUsd, action == "deposit" ? abi("deposit(uint256,address)", [word(amount), word(owner)]) : abi("withdraw(uint256,address,address)", [word(amount), word(owner), word(owner)]), action == "deposit" ? yvUsdAsset : nil, action == "deposit" ? yvUsd : nil, "USDC", 6)
    } else if variant == "locked", stage == "single", action == "deposit" {
      base = (yvUsdZap, abi("zapIn(uint256,address)", [word(amount), word(owner)]), yvUsdAsset, yvUsdZap, "USDC", 6)
    } else if variant == "locked", stage == "single", action == "start-cooldown" {
      base = (yvUsdLocked, abi("startCooldown(uint256)", [word(amount)]), nil, nil, "Locked yvUSD", 6)
    } else if variant == "locked", stage == "single", action == "cancel-cooldown", amount == .zero {
      base = (yvUsdLocked, abi("cancelCooldown()", []), nil, nil, "Locked yvUSD", 6)
    } else if variant == "locked", stage == "locked-unlock", action == "withdraw" {
      base = (yvUsdLocked, abi("withdraw(uint256,address,address)", [word(amount), word(owner), word(owner)]), nil, nil, "yvUSD", 6)
    } else { base = nil }
    guard let base else { return nil }
    if profile == "action" { return (base.target, base.data, "yvUSD", base.symbol, base.decimals) }
    guard let token = base.approvalToken, let spender = base.spender else { return nil }
    let approvalAmount = profile == "approval-reset" ? IOSUInt256.zero : amount
    guard profile == "approval-reset" || profile == "approval-exact" else { return nil }
    return (token, abi("approve(address,uint256)", [word(address(spender)!), word(approvalAmount)]), "yvUSD", base.symbol, base.decimals)
  }

  private static func yBoldStep(variant: String, action: String, stage: String, amount: IOSUInt256,
                                owner: Data, profile: String) -> (target: String, data: Data, name: String, symbol: String, decimals: Int)? {
    guard stage == "single" else { return nil }
    let base: (target: String, data: Data, token: String, spender: String, symbol: String)?
    if variant == "direct", action == "stake" {
      base = (yBoldStaked, abi("deposit(uint256,address)", [word(amount), word(owner)]), yBold, yBoldStaked, "yBOLD")
    } else if variant == "staked", action == "deposit" {
      base = (yBoldZap, abi("zapIn(uint256,address)", [word(amount), word(owner)]), yBoldAsset, yBoldZap, "BOLD")
    } else if variant == "staked", action == "withdraw" {
      base = (yBoldZap, abi("zapOut(uint256,address,uint256)", [word(amount), word(owner), word(.zero)]), yBoldStaked, yBoldZap, "ysyBOLD")
    } else { base = nil }
    guard let base else { return nil }
    if profile == "action" { return (base.target, base.data, "Staked yBOLD", base.symbol, 18) }
    guard profile == "approval-reset" || profile == "approval-exact" else { return nil }
    return (base.token, abi("approve(address,uint256)", [word(address(base.spender)!), word(profile == "approval-reset" ? .zero : amount)]), "Staked yBOLD", base.symbol, 18)
  }

  private static func abi(_ signature: String, _ words: [Data]) -> Data {
    var data = Data(IOSKeccak256.hash(Data(signature.utf8)).prefix(4))
    for word in words { data.append(word) }
    return data
  }

  private static func address(_ text: String) -> Data? {
    guard text.utf8.count == 42, text.hasPrefix("0x") else { return nil }
    var bytes = Data(capacity: 20); var index = text.index(text.startIndex, offsetBy: 2)
    while index < text.endIndex { let end = text.index(index, offsetBy: 2); guard let byte = UInt8(text[index..<end], radix: 16) else { return nil }; bytes.append(byte); index = end }
    return bytes
  }

  private static func word(_ address: Data) -> Data {
    var output = Data(repeating: 0, count: 12)
    output.append(address)
    return output
  }
  private static func word(_ value: IOSUInt256) -> Data {
    var output = Data()
    for limb in value.limbs.reversed() { var bigEndian = limb.bigEndian; Swift.withUnsafeBytes(of: &bigEndian) { output.append(contentsOf: $0) } }
    return output
  }
}

/// Earn adds only fixed, step-specific comprehension disclosures to the core
/// contract-call review. No APY, TVL, remote metadata, or requester claims are
/// rendered by this signing boundary.
enum IOSEarnWorkflowReviewPresentation {
  static func make(for request: IOSEarnWorkflowRequest) -> IOSContractCallReviewPresentation {
    let action: String
    switch request.stepProfile {
    case "approval-reset": action = "Reset token approval"
    case "approval-exact": action = "Set exact token approval"
    default: action = "Complete Earn step"
    }
    var warnings = [
      "Each Earn step is independent. Completing this step does not authorize any later step; partial completion can remain onchain.",
      "Built-in Earn catalog only. This review is not a requester endorsement and does not show yield, APY, TVL, or a risk tier.",
    ]
    if request.stepProfile == "approval-reset" {
      warnings.insert("This resets an existing token approval to zero. A later exact approval needs a fresh onchain observation and separate review.", at: 0)
    }
    if request.stepProfile == "action" {
      warnings.append("A cooldown or withdrawal consequence may remain onchain after this independent step. Review the exact calldata and contract before continuing.")
    }
    return IOSContractCallReviewPresentation(
      title: action,
      approvalLabel: "Continue with Earn step",
      detailAcknowledgement: "I reviewed the exact Earn step, full contract, calldata, value, and fees",
      supplementalWarnings: warnings,
      summary: request.descriptor.summary
    )
  }
}
