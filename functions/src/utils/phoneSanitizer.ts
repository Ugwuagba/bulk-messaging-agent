/**
 * Sanitizes and converts a raw phone number into a clean E.164 formatted string
 * and a valid WhatsApp JID (e.g. 2348012345678@s.whatsapp.net).
 *
 * @param phone Raw phone number string from user input or Firestore document
 * @param defaultCountryCode Default international country code without '+' (defaults to '234' for Nigeria / Africa/Lagos target)
 * @returns Object containing isValid, e164, jid, and optional error string
 */
export interface SanitizedPhoneResult {
  isValid: boolean;
  e164: string;
  jid: string;
  error?: string;
}

export function sanitizePhoneNumber(
  phone: string | number | undefined | null,
  defaultCountryCode = "234"
): SanitizedPhoneResult {
  if (!phone) {
    return {
      isValid: false,
      e164: "",
      jid: "",
      error: "Phone number is null, undefined, or empty",
    };
  }

  // Convert to string and remove all non-numeric characters except leading '+' if present
  const rawString = String(phone).trim();
  let cleaned = rawString.replace(/[^\d+]/g, "");

  if (!cleaned) {
    return {
      isValid: false,
      e164: "",
      jid: "",
      error: "No numeric digits found in input",
    };
  }

  // Handle leading '+'
  let hasPlus = false;
  if (cleaned.startsWith("+")) {
    hasPlus = true;
    cleaned = cleaned.substring(1);
  }

  // Remove any non-digits remaining
  let digitsOnly = cleaned.replace(/\D/g, "");

  // If starts with national zero (e.g., 080... or 070...), strip leading 0 and attach default country code
  if (digitsOnly.startsWith("0")) {
    digitsOnly = defaultCountryCode + digitsOnly.substring(1);
  } else if (!hasPlus && digitsOnly.length <= 10) {
    // If local number without leading zero (e.g. 8031234567), attach default country code
    digitsOnly = defaultCountryCode + digitsOnly;
  }

  // Basic length validation (E.164 numbers are between 7 and 15 digits)
  if (digitsOnly.length < 7 || digitsOnly.length > 15) {
    return {
      isValid: false,
      e164: `+${digitsOnly}`,
      jid: `${digitsOnly}@s.whatsapp.net`,
      error: `Invalid phone length (${digitsOnly.length} digits). E.164 specifies 7-15 digits.`,
    };
  }

  const e164 = `+${digitsOnly}`;
  const jid = `${digitsOnly}@s.whatsapp.net`;

  return {
    isValid: true,
    e164,
    jid,
  };
}

/**
 * Alias helper for sanitizePhoneNumber
 */
export const sanitizeToJid = sanitizePhoneNumber;
