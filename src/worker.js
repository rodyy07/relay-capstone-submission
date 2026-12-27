import { db } from './db.js';
import { processQueuedRuns, recoverInterruptedRuns } from './workflow.js';

recoverInterruptedRuns();
console.log('Relay worker started.');
let busy = false;
setInterval(async () => {
  if (busy) return; busy = true;
  try { await processQueuedRuns(); } catch (error) { console.error('Worker error:', error); }
  finally { busy = false; }
}, 250);
process.on('SIGINT', () => { db.close(); process.exit(0); });
process.on('SIGTERM', () => { db.close(); process.exit(0); });
