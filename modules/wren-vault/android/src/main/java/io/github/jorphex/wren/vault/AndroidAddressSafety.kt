package io.github.jorphex.wren.vault

internal typealias AndroidAddressSafetyHints = Map<String, List<Int>>

/** Advisory metadata is bound to an exact address and never enters a signing parser. */
internal object AndroidAddressSafety {
  private val addressPattern = Regex("0x[0-9a-f]{40}")
  private val sampledPositions = setOf(0, 1, 2, 3, 7, 11, 15, 19, 23, 27, 31, 35, 36, 37, 38, 39)

  fun parse(value: Any?): AndroidAddressSafetyHints {
    val rows = value as? List<*> ?: return emptyMap()
    if (rows.size > 8) return emptyMap()
    val hints = mutableMapOf<String, List<Int>>()
    for (row in rows) {
      val fields = row as? Map<*, *> ?: return emptyMap()
      if (fields.keys != setOf("address", "matchingPositions")) return emptyMap()
      val address = fields["address"] as? String ?: return emptyMap()
      if (!addressPattern.matches(address) || address in hints) return emptyMap()
      val positions = fields["matchingPositions"] as? List<*> ?: return emptyMap()
      if (positions.isNotEmpty() && positions.size !in 7..sampledPositions.size) return emptyMap()
      val parsed = positions.map { raw ->
        val number = raw as? Number ?: return emptyMap()
        val index = number.toInt()
        if (number.toDouble() != index.toDouble() || index !in sampledPositions) return emptyMap()
        index
      }
      if (parsed.zipWithNext().any { (first, next) -> first >= next }) return emptyMap()
      hints[address] = parsed
    }
    return hints
  }
}
