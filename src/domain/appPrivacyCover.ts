export const APP_PRIVACY_COVER_DEFAULT = "off" as const;

export type AppPrivacyCoverPreference = "off" | "on";

export function revalidateAppPrivacyCoverPreference(
  candidate: unknown,
): AppPrivacyCoverPreference {
  if (candidate === "off" || candidate === "on") return candidate;
  throw new Error("Invalid app privacy cover preference");
}
