import { createContact, type Contact } from "./contact";

export const WREN_CONTACT_ARCHIVE_FORMAT = "wren-contacts" as const;
export const WREN_CONTACT_ARCHIVE_VERSION = 1 as const;
export const MAX_CONTACT_ARCHIVE_BYTES = 1_048_576;

export interface ContactArchiveEntry {
  readonly label: string;
  readonly address: string;
  readonly note?: string;
}

export interface WrenContactArchive {
  readonly format: typeof WREN_CONTACT_ARCHIVE_FORMAT;
  readonly version: typeof WREN_CONTACT_ARCHIVE_VERSION;
  readonly exportedAt: number;
  readonly contacts: readonly ContactArchiveEntry[];
}

function invalid(message: string): never {
  throw new Error(`Invalid Wren contact archive: ${message}`);
}

function exactRecord(
  value: unknown,
  keys: ReadonlySet<string>,
): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    invalid("shape");
  try {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) invalid("shape");
    const result: Record<string, unknown> = Object.create(null);
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== "string" || !keys.has(key)) invalid("shape");
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) invalid("shape");
      result[key] = descriptor.value;
    }
    return result;
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.startsWith("Invalid Wren contact archive:")
    ) {
      throw error;
    }
    invalid("shape");
  }
}

function timestamp(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0)
    invalid("export time");
  return value as number;
}

function entry(value: unknown): ContactArchiveEntry {
  const record = exactRecord(value, new Set(["label", "address", "note"]));
  if (!Object.hasOwn(record, "label") || !Object.hasOwn(record, "address")) {
    invalid("contact shape");
  }
  try {
    // Reuse the authoritative contact canonicalizer. Archive records never
    // transfer local IDs, timestamps, or an outside-Wren attestation.
    const canonical = createContact({
      id: "contact:00000000000000000000000000000000",
      label: record.label as string,
      address: record.address as string,
      ...(Object.hasOwn(record, "note") ? { note: record.note as string } : {}),
      createdAt: 1,
      updatedAt: 1,
    });
    return Object.freeze({
      label: canonical.label,
      address: canonical.address,
      ...(canonical.note === undefined ? {} : { note: canonical.note }),
    });
  } catch {
    invalid("contact");
  }
}

export function parseWrenContactArchive(source: string): WrenContactArchive {
  if (
    typeof source !== "string" ||
    new TextEncoder().encode(source).byteLength > MAX_CONTACT_ARCHIVE_BYTES
  ) {
    invalid("file size");
  }
  let value: unknown;
  try {
    value = JSON.parse(source) as unknown;
  } catch {
    invalid("JSON");
  }
  const record = exactRecord(
    value,
    new Set(["format", "version", "exportedAt", "contacts"]),
  );
  if (
    record.format !== WREN_CONTACT_ARCHIVE_FORMAT ||
    record.version !== WREN_CONTACT_ARCHIVE_VERSION ||
    !Array.isArray(record.contacts) ||
    record.contacts.length > 1_000
  ) {
    invalid("version or contacts");
  }
  return Object.freeze({
    format: WREN_CONTACT_ARCHIVE_FORMAT,
    version: WREN_CONTACT_ARCHIVE_VERSION,
    exportedAt: timestamp(record.exportedAt),
    contacts: Object.freeze(record.contacts.map(entry)),
  });
}

export function serializeWrenContactArchive(
  contacts: readonly Contact[],
  exportedAt: number,
): string {
  if (!Number.isSafeInteger(exportedAt) || exportedAt <= 0)
    invalid("export time");
  const archive: WrenContactArchive = Object.freeze({
    format: WREN_CONTACT_ARCHIVE_FORMAT,
    version: WREN_CONTACT_ARCHIVE_VERSION,
    exportedAt,
    contacts: Object.freeze(
      contacts.map((contact) =>
        Object.freeze({
          label: contact.label,
          address: contact.address,
          ...(contact.note === undefined ? {} : { note: contact.note }),
        }),
      ),
    ),
  });
  const serialized = `${JSON.stringify(archive)}\n`;
  if (
    new TextEncoder().encode(serialized).byteLength > MAX_CONTACT_ARCHIVE_BYTES
  ) {
    invalid("file size");
  }
  return serialized;
}
