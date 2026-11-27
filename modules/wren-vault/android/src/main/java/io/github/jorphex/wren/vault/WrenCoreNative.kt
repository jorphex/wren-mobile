package io.github.jorphex.wren.vault

import java.nio.ByteBuffer

internal object WrenCoreNative {
  init {
    System.loadLibrary("wren_core_ffi")
  }

  external fun abiVersion(): Int

  external fun selfTest(): Boolean

  /** All arguments are exact-capacity direct buffers; Rust wipes both mutable inputs. */
  external fun importWeb3KeystoreV3(
    keystoreJson: ByteBuffer,
    password: ByteBuffer,
    plaintextOut: ByteBuffer,
    addressOut: ByteBuffer,
  ): Int

  external fun wipeSecret(secret: ByteBuffer): Int

  /** Hashes the exact logical message prefix; both buffers must be direct. */
  external fun personalSignDigest(
    message: ByteBuffer,
    messageLength: Int,
    digestOut: ByteBuffer,
  ): Int

  /** High 32 bits are status; low 32 bits are the display-safe review JSON length. */
  external fun analyzeEip712V4(
    typedDataJson: ByteBuffer,
    typedDataJsonLength: Int,
    activeChainId: ByteBuffer,
    activeChainIdLength: Int,
    reviewOut: ByteBuffer,
    analysisOut: ByteBuffer,
  ): Long

  /** Dedicated legacy V3 analyzer. Exact input bytes are never routed through V4. */
  external fun analyzeEip712V3(
    typedDataJson: ByteBuffer,
    typedDataJsonLength: Int,
    activeChainId: ByteBuffer,
    activeChainIdLength: Int,
    reviewOut: ByteBuffer,
    analysisOut: ByteBuffer,
  ): Long

  /** Strictly analyzes an exact logical unsigned type-2 native-transfer prefix. */
  external fun analyzeNativeTransfer(
    unsignedTransaction: ByteBuffer,
    unsignedTransactionLength: Int,
    analysisOut: ByteBuffer,
  ): Int

  /** Dedicated parent/replacement type-2 review; status is never generic signer authority. */
  external fun analyzeEip1559Replacement(
    signedParent: ByteBuffer,
    signedParentLength: Int,
    replacementUnsigned: ByteBuffer,
    replacementUnsignedLength: Int,
    admission: ByteBuffer,
    kind: Int,
    candidates: ByteBuffer,
    candidatesLength: Int,
    analysisOut: ByteBuffer,
  ): Int

  /** High 32 bits are status; low 32 bits are the canonical replacement raw length. */
  external fun finalizeEip1559Replacement(
    signedParent: ByteBuffer,
    signedParentLength: Int,
    replacementUnsigned: ByteBuffer,
    replacementUnsignedLength: Int,
    admission: ByteBuffer,
    kind: Int,
    candidates: ByteBuffer,
    candidatesLength: Int,
    reviewedCommitment: ByteBuffer,
    signature: ByteBuffer,
    rawTransactionOut: ByteBuffer,
    transactionHashOut: ByteBuffer,
    recoveredSignerOut: ByteBuffer,
  ): Long

  /** Strictly analyzes one type-4 self-revocation template and selected authority. */
  external fun analyzeEip7702Revoke(
    template: ByteBuffer,
    templateLength: Int,
    authority: ByteBuffer,
    analysisOut: ByteBuffer,
  ): Int

  /** High 32 bits are status; low 32 bits are the signed type-4 length. */
  external fun finalizeEip7702Revoke(
    template: ByteBuffer,
    templateLength: Int,
    authority: ByteBuffer,
    authorizationSignature: ByteBuffer,
    outerSignature: ByteBuffer,
    rawTransactionOut: ByteBuffer,
    transactionHashOut: ByteBuffer,
    recoveredSignerOut: ByteBuffer,
    recoveredAuthorizationOut: ByteBuffer,
  ): Long

  /** Computes the outer type-4 digest after replacing the one authorization signature. */
  external fun eip7702RevokeOuterDigest(
    template: ByteBuffer,
    templateLength: Int,
    authority: ByteBuffer,
    authorizationSignature: ByteBuffer,
    digestOut: ByteBuffer,
  ): Int

  /** High 32 bits are status; low 32 bits are the canonical signed transaction length. */
  external fun finalizeNativeTransfer(
    unsignedTransaction: ByteBuffer,
    unsignedTransactionLength: Int,
    signature: ByteBuffer,
    rawTransactionOut: ByteBuffer,
    transactionHashOut: ByteBuffer,
    recoveredSignerOut: ByteBuffer,
  ): Long

  /** Strictly analyzes one exact logical type-2 contract-call and its code observations. */
  external fun analyzeContractCall(
    unsignedTransaction: ByteBuffer,
    unsignedTransactionLength: Int,
    senderCode: ByteBuffer,
    senderCodeLength: Int,
    targetCode: ByteBuffer,
    targetCodeLength: Int,
    admittedChain: ByteBuffer?,
    analysisOut: ByteBuffer,
  ): Int

  /** High 32 bits are status; low 32 bits are the canonical signed transaction length. */
  external fun finalizeContractCall(
    unsignedTransaction: ByteBuffer,
    unsignedTransactionLength: Int,
    senderCode: ByteBuffer,
    senderCodeLength: Int,
    targetCode: ByteBuffer,
    targetCodeLength: Int,
    admittedChain: ByteBuffer?,
    reviewedCommitment: ByteBuffer,
    signature: ByteBuffer,
    rawTransactionOut: ByteBuffer,
    transactionHashOut: ByteBuffer,
    recoveredSignerOut: ByteBuffer,
  ): Long

  /** Exact ERC-20 transfer analysis with a native-only fixed admission tuple. */
  external fun analyzeErc20Transfer(
    unsignedTransaction: ByteBuffer,
    unsignedTransactionLength: Int,
    admission: ByteBuffer,
    analysisOut: ByteBuffer,
  ): Int

  /** High 32 bits are status; low 32 bits are the canonical signed transaction length. */
  external fun finalizeErc20Transfer(
    unsignedTransaction: ByteBuffer,
    unsignedTransactionLength: Int,
    admission: ByteBuffer,
    reviewedCommitment: ByteBuffer,
    signature: ByteBuffer,
    rawTransactionOut: ByteBuffer,
    transactionHashOut: ByteBuffer,
    recoveredSignerOut: ByteBuffer,
  ): Long

  /** Recovers a raw 20-byte address from exact digest and canonical `r || s || yParity` buffers. */
  external fun recoverEvmAddress(
    digest: ByteBuffer,
    signature: ByteBuffer,
    addressOut: ByteBuffer,
  ): Int

  external fun generateVaultId(vaultIdOut: ByteBuffer): Int

  external fun buildEnvelopeHeader(
    vaultId: ByteBuffer,
    nonce: ByteBuffer,
    aadOut: ByteBuffer,
  ): Int

  external fun joinEnvelope(
    aad: ByteBuffer,
    ciphertext: ByteBuffer,
    tag: ByteBuffer,
    envelopeOut: ByteBuffer,
  ): Int

  external fun parseEnvelope(
    envelope: ByteBuffer,
    aadOut: ByteBuffer,
    ciphertextOut: ByteBuffer,
    tagOut: ByteBuffer,
  ): Int

  external fun generateMnemonic(wordCount: Int, plaintextOut: ByteBuffer): Int

  external fun generatePrivateKey(privateKeyOut: ByteBuffer): Int

  external fun encodeMnemonic(phrase: ByteBuffer, plaintextOut: ByteBuffer): Int

  external fun encodePrivateKey(privateKey: ByteBuffer, plaintextOut: ByteBuffer): Int

  external fun deriveEvmAddress(
    plaintext: ByteBuffer,
    path: ByteBuffer,
    pathLength: Int,
    addressOut: ByteBuffer,
  ): Int

  external fun signEvmDigest(
    plaintext: ByteBuffer,
    path: ByteBuffer,
    pathLength: Int,
    digest: ByteBuffer,
    signatureOut: ByteBuffer,
  ): Int

  /** High 32 bits are status; low 32 bits are the zero-padded phrase length. */
  external fun exportMnemonic(plaintext: ByteBuffer, phraseOut: ByteBuffer): Long

  external fun exportPrivateKey(plaintext: ByteBuffer, privateKeyOut: ByteBuffer): Int
}
