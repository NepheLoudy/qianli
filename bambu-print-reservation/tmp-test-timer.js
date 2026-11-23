// 定时器挂载实测：隔离环境 start() → 检查 _externalWatchTimer/首轮 setTimeout
const os = require('os'); const path = require('path');
for (const [k, v] of Object.entries({
  RESERVATIONS_STORE_FILE: path.join(os.tmpdir(), `tt-res-${process.pid}.json`),
  RESERVATIONS_UPLOAD_DIR: path.join(os.tmpdir(), `tt-up-${process.pid}`),
  DISPATCH_STATE_FILE: path.join(os.tmpdir(), `tt-ds-${process.pid}.json`),
  QUIET_BACKLOG_FILE: path.join(os.tmpdir(), `tt-qb-${process.pid}.json`),
  QUIET_HOURS_DISABLED: '1', BOT_WEBHOOK_URL: '',
  AUTH_STORE_FILE: path.join(os.tmpdir(), `tt-auth-${process.pid}.json`),
  PROCESS_RULES_FILE: path.join(os.tmpdir(), `tt-rules-${process.pid}.json`),
  RULE_SUGGESTIONS_FILE: path.join(os.tmpdir(), `tt-sug-${process.pid}.json`),
  TRAINING_SAMPLES_FILE: path.join(os.tmpdir(), `tt-train-${process.pid}.json`),
  TRAINING_FILES_DIR: path.join(os.tmpdir(), `tt-tf-${process.pid}`),
  PRINTER_HOSTS: '', PRINTER_ACCESS_CODES: '', PRINTER_SERIALS: '', PRINTER_NAMES: '', PRINTER_MODELS: '',
})) process.env[k] = v;
const dispatcher = require('./src/services/dispatcher');
dispatcher.start();
setTimeout(() => {
  console.log('started:', dispatcher.started);
  console.log('_externalWatchTimer:', typeof dispatcher._externalWatchTimer, !!dispatcher._externalWatchTimer);
  console.log('receiptTtlTimer:', !!dispatcher.receiptTtlTimer);
  console.log('visualWatchTimer:', !!dispatcher.visualWatchTimer);
  // 直接调用 sweep 看行为（receiptHold 空 → 应静默完成）
  dispatcher.sweepExternalVisualWatch().then(() => {
    console.log('sweep call: OK');
    process.exit(0);
  }).catch((e) => { console.log('sweep ERR:', e.message); process.exit(1); });
}, 2000);
