// For a forgotten password: run "npm run reset-password" on the computer that runs Vibo.
import * as db from './db.js';
db.saveSettings({ passwordHash: '' });
db.clearSessions();
db.log('security', 'The password was removed from the command line', { level: 'warning' });
console.log('Password removed. Open Vibo on this computer to set a new one. Internet access is blocked until you do.');
