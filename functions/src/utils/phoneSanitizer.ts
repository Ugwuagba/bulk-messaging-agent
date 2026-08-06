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

  // If already starts with a recognized international country code (e.g. 233, 260, 254, 237, 223, 250, 265, 92, 234)
  const knownCountryCodes = ["234", "233", "260", "254", "237", "223", "250", "265", "92", "256", "237"];
  const matchesKnownCountry = knownCountryCodes.some((cc) => digitsOnly.startsWith(cc) && digitsOnly.length >= 11);

  if (!matchesKnownCountry) {
    if (digitsOnly.startsWith("0")) {
      const rest = digitsOnly.substring(1);
      // Ghana mobile prefixes (020, 023, 024, 026, 027, 028, 050, 053, 054, 055, 057, 059)
      if (/^(20|23|24|26|27|28|50|53|54|55|57|59)/.test(rest) && rest.length === 9) {
        digitsOnly = "233" + rest;
      }
      // Zambia mobile prefixes (095, 096, 097, 075, 076, 077)
      else if (/^(95|96|97|75|76|77)/.test(rest) && rest.length === 9) {
        digitsOnly = "260" + rest;
      }
      // Rwanda mobile prefixes (078, 079, 072, 073)
      else if (/^(78|79|72|73)/.test(rest) && rest.length === 9) {
        digitsOnly = "250" + rest;
      }
      // Nigeria mobile prefixes (070, 080, 081, 090, 091)
      else if (/^(70|80|81|90|91)/.test(rest) && rest.length === 10) {
        digitsOnly = "234" + rest;
      } else {
        digitsOnly = defaultCountryCode + rest;
      }
    } else if (!hasPlus && digitsOnly.length <= 10) {
      digitsOnly = defaultCountryCode + digitsOnly;
    }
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
