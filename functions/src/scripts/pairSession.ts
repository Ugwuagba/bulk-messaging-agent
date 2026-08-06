import { getWhatsAppClient } from "../services/whatsappClient";

/**
 * Pair Session Helper Script
 * Allows administrators to run `npm run pair` locally to scan the QR code,
 * complete initial WhatsApp authentication, and save session keys directly into Firestore.
 */
async function runPairing() {
  console.log("Starting WhatsApp pairing script...");
  console.log("Connecting to WhatsApp via Baileys and listening for authentication QR code...\n");

  try {
    const socket = await getWhatsAppClient();

    socket.ev.on("connection.update", (update) => {
      const { connection } = update;
      if (connection === "open") {
        console.log("\n=======================================================");
        console.log("🎉 SUCCESS! WhatsApp Session Authenticated & Persisted!");
        console.log("Credentials saved directly to Firestore `whatsapp_sessions`.");
        console.log("You can now deploy your Cloud Functions to Firebase safely.");
        console.log("=======================================================\n");
        process.exit(0);
      }
    });
  } catch (error) {
    console.error("Pairing script encountered an error:", error);
    process.exit(1);
  }
}

runPairing();
