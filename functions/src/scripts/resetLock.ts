import { db } from "../config/firebase";

async function resetLock() {
  await db.collection("broadcast_state").doc("current_run").set({
    isRunning: false,
    resetTime: new Date().toISOString()
  });
  console.log("Broadcast mutex lock successfully reset to isRunning: false.");
}

resetLock().then(() => process.exit(0)).catch((err) => {
  console.error(err);
  process.exit(1);
});
