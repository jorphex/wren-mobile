Pod::Spec.new do |s|
  s.name           = 'WrenVault'
  s.version        = '0.1.0'
  s.summary        = 'Native secret-vault boundary for Wren Mobile'
  s.description    = 'Fail-closed iOS vault module for Wren Mobile.'
  s.author         = 'jorphex'
  s.homepage       = 'https://github.com/jorphex/wren-mobile'
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: 'https://github.com/jorphex/wren-mobile.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.script_phase = {
    :name => 'Build locked Wren Rust core',
    :script => '"${PODS_TARGET_SRCROOT}/../../../scripts/build-rust-core-ios.sh" "${PLATFORM_NAME}"',
    :execution_position => :before_compile,
    :always_out_of_date => '1',
    :input_files => [
      '${PODS_TARGET_SRCROOT}/../../../Cargo.lock',
      '${PODS_TARGET_SRCROOT}/../../../Cargo.toml',
      '${PODS_TARGET_SRCROOT}/../../../rust-toolchain.toml',
      '${PODS_TARGET_SRCROOT}/../../../crates/wren-core/Cargo.toml',
      '${PODS_TARGET_SRCROOT}/../../../crates/wren-core/src/lib.rs',
      '${PODS_TARGET_SRCROOT}/../../../crates/wren-core/src/eip712.rs',
      '${PODS_TARGET_SRCROOT}/../../../crates/wren-core/src/contract_call.rs',
      '${PODS_TARGET_SRCROOT}/../../../crates/wren-core/src/erc20_transfer.rs',
      '${PODS_TARGET_SRCROOT}/../../../crates/wren-core/src/eip7702_revocation.rs',
      '${PODS_TARGET_SRCROOT}/../../../crates/wren-core/src/eip1559_replacement.rs',
      '${PODS_TARGET_SRCROOT}/../../../crates/wren-core/src/native_transfer.rs',
      '${PODS_TARGET_SRCROOT}/../../../crates/wren-core/src/rlp_integer.rs',
      '${PODS_TARGET_SRCROOT}/../../../crates/wren-core/src/vault.rs',
      '${PODS_TARGET_SRCROOT}/../../../crates/wren-core/src/web3_keystore.rs',
      '${PODS_TARGET_SRCROOT}/../../../crates/wren-core-ffi/Cargo.toml',
      '${PODS_TARGET_SRCROOT}/../../../crates/wren-core-ffi/src/lib.rs',
      '${PODS_TARGET_SRCROOT}/../../../modules/wren-vault/ios/IOSErc20Transfer.swift',
      '${PODS_TARGET_SRCROOT}/../../../modules/wren-vault/ios/IOSEip7702Revocation.swift',
      '${PODS_TARGET_SRCROOT}/../../../modules/wren-vault/ios/IOSEip1559Replacement.swift',
      '${PODS_TARGET_SRCROOT}/../../../modules/wren-vault/ios/IOSSweepCall.swift',
      '${PODS_TARGET_SRCROOT}/../../../scripts/build-rust-core-ios.sh'
    ]
  }

  # Swift/Objective-C compatibility
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'OTHER_LDFLAGS' => '$(inherited) -lwren_core_ffi',
    'LIBRARY_SEARCH_PATHS[sdk=iphoneos*]' => '$(inherited) "$(PODS_TARGET_SRCROOT)/../../../target/aarch64-apple-ios/release"',
    'LIBRARY_SEARCH_PATHS[sdk=iphonesimulator*][arch=arm64]' => '$(inherited) "$(PODS_TARGET_SRCROOT)/../../../target/aarch64-apple-ios-sim/release"',
    'LIBRARY_SEARCH_PATHS[sdk=iphonesimulator*][arch=x86_64]' => '$(inherited) "$(PODS_TARGET_SRCROOT)/../../../target/x86_64-apple-ios/release"',
  }

  s.source_files = "**/*.{h,m,mm,swift,hpp,cpp}"
  s.exclude_files = "Tests/**/*"
  s.public_header_files = 'WrenCore.h'
end
