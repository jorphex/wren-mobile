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
      var contractCall = IOSContractCallRequestParser.parseFixedEarn(nested, nowMs: nowMs),
      ["eip155:1", "eip155:8453", "eip155:747474"].contains(contractCall.chain.id),
      !contractCall.chain.testnet,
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
  let chainName: String
  let targetRole: String

  var summary: String {
    if action == "cancel-cooldown" {
      return "\(vaultName) · Cancel cooldown\nNo token amount moves in this call."
    }
    let rendered = IOSNativeTransferReviewPolicy.format(amount, decimals: decimals, symbol: symbol)
    return "\(vaultName) · \(actionLabel) · \(chainName)\nExact amount: \(rendered)\nRaw base units: \(amount.decimal)"
  }
}

/// Fixed eight-vault catalog and ABI fence for Earn. The outer request can
/// name a policy step, but it cannot select a chain, target, selector,
/// receiver, spender, loss tolerance, display symbol, or decimal scale.
enum IOSEarnWorkflowCatalog {
  typealias ExpectedCall = (
    target: String, data: Data, name: String, variantName: String,
    symbol: String, decimals: Int, chainId: String, chainName: String,
    targetRole: String
  )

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
  private static let baseUsdcH = "0xc3BD0A2193c8F027B82ddE3611D18589ef3f62a9"
  private static let baseUsdc = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"
  private static let katanaVbUsdc = "0x80c34BD3A3569E126e7055831036aa7b212cB159"
  private static let katanaVbUsdcAsset = "0x203A662b0BD271A6ed5a60EdFbd04bFce608FD36"
  private static let katanaVbEth = "0xE007CA01894c863d7898045ed5A3B4Abf0b18f37"
  private static let katanaVbEthAsset = "0xEE7D8BCFb72bC1880D0Cf19822eB0A2e6577aB62"
  private static let katanaVbUsdt = "0x9A6bd7B6Fd5C4F87eb66356441502fc7dCdd185B"
  private static let katanaVbUsdtAsset = "0x2DCa96907fde857dd3D816880A0df407eeB2D2F2"

  static func validate(request: [String: Any], profile: String,
                       contractCall: IOSContractCallRequest) -> IOSEarnWorkflowDescriptor? {
    guard let vaultId = request["vaultId"] as? String,
      let variantId = request["variantId"] as? String,
      let action = request["action"] as? String,
      let stage = request["stage"] as? String,
      let amountText = request["amountBaseUnits"] as? String,
      let amount = IOSUInt256(decimal: amountText, maximumDigits: 78),
      (action == "cancel-cooldown") == (amount == .zero),
      contractCall.value == .zero,
      let expected = expectedCall(vaultId: vaultId, variantId: variantId, action: action,
        stage: stage, amount: amount, owner: contractCall.signer.addressBytes, profile: profile),
      contractCall.chain.id == expected.chainId,
      contractCall.chain.name == (expected.chainId == "eip155:1" ? "Mainnet" : expected.chainName),
      let target = address(expected.target), contractCall.target == target,
      contractCall.calldata == expected.data
    else { return nil }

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
    return IOSEarnWorkflowDescriptor(
      vaultName: expected.name, variantName: expected.variantName,
      actionLabel: actionLabel, symbol: expected.symbol, decimals: expected.decimals,
      amount: amount, action: action, chainName: expected.chainName,
      targetRole: expected.targetRole
    )
  }

  static func expectedCall(vaultId: String, variantId: String, action: String, stage: String,
                           amount: IOSUInt256, owner: Data, profile: String) -> ExpectedCall? {
    guard (action == "cancel-cooldown") == (amount == .zero) else { return nil }
    switch vaultId {
    case "ethereum-yvusds-1":
      return direct(vault: usds, asset: usdsAsset, name: "USDS-1 yVault", symbol: "USDS", shareSymbol: "yvUSDS-1", decimals: 18,
        chainId: "eip155:1", chainName: "Ethereum", variant: variantId, action: action,
        stage: stage, amount: amount, owner: owner, profile: profile)
    case "ethereum-yvweth-1":
      return direct(vault: weth, asset: wethAsset, name: "WETH-1 yVault", symbol: "WETH", shareSymbol: "yvWETH-1", decimals: 18,
        chainId: "eip155:1", chainName: "Ethereum", variant: variantId, action: action,
        stage: stage, amount: amount, owner: owner, profile: profile)
    case "base-yvusdc-h":
      return direct(vault: baseUsdcH, asset: baseUsdc, name: "USDC Horizon yVault", symbol: "USDC", shareSymbol: "yvUSDC-H", decimals: 6,
        chainId: "eip155:8453", chainName: "Base", variant: variantId, action: action,
        stage: stage, amount: amount, owner: owner, profile: profile)
    case "katana-yvvbusdc":
      return direct(vault: katanaVbUsdc, asset: katanaVbUsdcAsset, name: "vbUSDC yVault", symbol: "vbUSDC", shareSymbol: "yvvbUSDC", decimals: 6,
        chainId: "eip155:747474", chainName: "Katana", variant: variantId, action: action,
        stage: stage, amount: amount, owner: owner, profile: profile)
    case "katana-yvvbeth":
      return direct(vault: katanaVbEth, asset: katanaVbEthAsset, name: "vbETH yVault", symbol: "vbETH", shareSymbol: "yvvbETH", decimals: 18,
        chainId: "eip155:747474", chainName: "Katana", variant: variantId, action: action,
        stage: stage, amount: amount, owner: owner, profile: profile)
    case "katana-yvvbusdt":
      return direct(vault: katanaVbUsdt, asset: katanaVbUsdtAsset, name: "vbUSDT yVault", symbol: "vbUSDT", shareSymbol: "yvvbUSDT", decimals: 6,
        chainId: "eip155:747474", chainName: "Katana", variant: variantId, action: action,
        stage: stage, amount: amount, owner: owner, profile: profile)
    case "ethereum-yvusd":
      return yvUsdStep(variant: variantId, action: action, stage: stage, amount: amount,
        owner: owner, profile: profile)
    case "ethereum-ybold":
      return yBoldStep(variant: variantId, action: action, stage: stage, amount: amount,
        owner: owner, profile: profile)
    default: return nil
    }
  }

  private static func direct(
    vault: String, asset: String, name: String, symbol: String, shareSymbol: String, decimals: Int,
    chainId: String, chainName: String, variant: String, action: String, stage: String,
    amount: IOSUInt256, owner: Data, profile: String
  ) -> ExpectedCall? {
    guard variant == "direct" else { return nil }
    let call: Data
    let target: String
    let role: String
    if profile == "approval-reset" || profile == "approval-exact" {
      guard action == "deposit", stage == "single", let spender = address(vault) else { return nil }
      call = abi("approve(address,uint256)", [word(spender), word(profile == "approval-reset" ? .zero : amount)])
      target = asset; role = "asset-token"
    } else if profile == "action", action == "deposit", stage == "single" {
      call = abi("deposit(uint256,address)", [word(amount), word(owner)])
      target = vault; role = "vault"
    } else if profile == "action", action == "withdraw", stage == "single" {
      call = abi("withdraw(uint256,address,address)", [word(amount), word(owner), word(owner)])
      target = vault; role = "vault"
    } else if profile == "action", action == "withdraw", stage == "redeem" {
      call = abi("redeem(uint256,address,address)", [word(amount), word(owner), word(owner)])
      target = vault; role = "vault"
    } else { return nil }
    let reviewSymbol = action == "withdraw" && stage == "redeem" ? shareSymbol : symbol
    return (target, call, name, name, reviewSymbol, decimals, chainId, chainName, role)
  }

  private static func yvUsdStep(
    variant: String, action: String, stage: String, amount: IOSUInt256,
    owner: Data, profile: String
  ) -> ExpectedCall? {
    let base: (target: String, data: Data, approvalToken: String?, spender: String?, symbol: String, role: String)?
    if variant == "unlocked", action == "deposit", stage == "single" {
      base = (yvUsd, abi("deposit(uint256,address)", [word(amount), word(owner)]), yvUsdAsset, yvUsd, "USDC", "vault")
    } else if variant == "unlocked", action == "withdraw", stage == "single" {
      base = (yvUsd, abi("withdraw(uint256,address,address)", [word(amount), word(owner), word(owner)]), nil, nil, "USDC", "vault")
    } else if variant == "unlocked", action == "withdraw", stage == "redeem" {
      base = (yvUsd, abi("redeem(uint256,address,address)", [word(amount), word(owner), word(owner)]), nil, nil, "yvUSD", "vault")
    } else if variant == "locked", stage == "single", action == "deposit" {
      base = (yvUsdZap, abi("zapIn(uint256,address)", [word(amount), word(owner)]), yvUsdAsset, yvUsdZap, "USDC", "periphery")
    } else if variant == "locked", stage == "single", action == "start-cooldown" {
      base = (yvUsdLocked, abi("startCooldown(uint256)", [word(amount)]), nil, nil, "Locked yvUSD", "companion")
    } else if variant == "locked", stage == "single", action == "cancel-cooldown" {
      base = (yvUsdLocked, abi("cancelCooldown()", []), nil, nil, "Locked yvUSD", "companion")
    } else if variant == "locked", stage == "locked-unlock", action == "withdraw" {
      base = (yvUsdLocked, abi("withdraw(uint256,address,address)", [word(amount), word(owner), word(owner)]), nil, nil, "yvUSD", "companion")
    } else if variant == "locked", stage == "locked-unlock-redeem", action == "withdraw" {
      base = (yvUsdLocked, abi("redeem(uint256,address,address)", [word(amount), word(owner), word(owner)]), nil, nil, "Locked yvUSD", "companion")
    } else { base = nil }
    guard let base else { return nil }
    let variantName = variant == "locked" ? "Locked yvUSD" : "yvUSD"
    if profile == "action" {
      return (base.target, base.data, "yvUSD", variantName, base.symbol, 6,
        "eip155:1", "Ethereum", base.role)
    }
    guard let token = base.approvalToken, let spender = base.spender,
      profile == "approval-reset" || profile == "approval-exact",
      let spenderBytes = address(spender)
    else { return nil }
    let approvalAmount = profile == "approval-reset" ? IOSUInt256.zero : amount
    return (token, abi("approve(address,uint256)", [word(spenderBytes), word(approvalAmount)]),
      "yvUSD", variantName, base.symbol, 6, "eip155:1", "Ethereum", "asset-token")
  }

  private static func yBoldStep(
    variant: String, action: String, stage: String, amount: IOSUInt256,
    owner: Data, profile: String
  ) -> ExpectedCall? {
    guard stage == "single" else { return nil }
    let base: (target: String, data: Data, token: String, spender: String, symbol: String, role: String)?
    if variant == "direct", action == "stake" {
      base = (yBoldStaked, abi("deposit(uint256,address)", [word(amount), word(owner)]), yBold, yBoldStaked, "yBOLD", "companion")
    } else if variant == "staked", action == "deposit" {
      base = (yBoldZap, abi("zapIn(uint256,address)", [word(amount), word(owner)]), yBoldAsset, yBoldZap, "BOLD", "periphery")
    } else if variant == "staked", action == "withdraw" {
      base = (yBoldZap, abi("zapOut(uint256,address,uint256)", [word(amount), word(owner), word(.zero)]), yBoldStaked, yBoldZap, "ysyBOLD", "periphery")
    } else { base = nil }
    guard let base else { return nil }
    if profile == "action" {
      return (base.target, base.data, "Staked yBOLD", "Staked yBOLD", base.symbol, 18,
        "eip155:1", "Ethereum", base.role)
    }
    guard profile == "approval-reset" || profile == "approval-exact",
      let spender = address(base.spender)
    else { return nil }
    let approvalRole = base.token == yBold ? "vault" :
      (base.token == yBoldStaked ? "companion" : "asset-token")
    return (base.token, abi("approve(address,uint256)", [
      word(spender), word(profile == "approval-reset" ? .zero : amount),
    ]), "Staked yBOLD", "Staked yBOLD",
      base.symbol, 18, "eip155:1", "Ethereum", approvalRole)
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
    var warnings = [String]()
    if request.stepProfile == "approval-reset" {
      warnings.append("This resets an existing token approval to zero. A later exact approval needs a fresh onchain observation and separate review.")
    } else if request.stepProfile == "approval-exact" {
      warnings.append("This approval is limited to the exact amount shown. It is not a standing or unlimited approval.")
    }
    warnings.append("This is a smart-contract interaction. Wren cannot guarantee execution or the contract outcome.")
    warnings.append("Each Earn step is independent. Completing this step does not authorize any later step; partial completion can remain onchain.")
    warnings.append("Built-in Earn catalog only. This review is not a requester endorsement and does not show yield, APY, TVL, or a risk tier.")
    switch request.contractCall.additionalFee {
    case .some(.opStackL1Fee(_, _, _)):
      warnings.append("Base includes the exact additional L1 data fee shown. It is included in the maximum network cost and balance after maximum.")
    case .some(.none):
      warnings.append("This fixed Earn route has no separate L1 data fee; the additional fee is exactly zero.")
    case .none:
      break
    }
    warnings.append("Signing returns only this step's raw transaction. Wren does not submit it or authorize a later step from this review.")
    if request.stepProfile == "action" {
      warnings.append("A cooldown or withdrawal consequence may remain onchain after this independent step. Review the exact calldata and contract before continuing.")
    }
    return IOSContractCallReviewPresentation(
      title: action,
      approvalLabel: "Continue with Earn step",
      detailAcknowledgement: "I reviewed the exact Earn step, full contract, calldata, value, and fees",
      supplementalWarnings: warnings,
      summary: request.descriptor.summary,
      networkName: request.descriptor.chainName
    )
  }
}
