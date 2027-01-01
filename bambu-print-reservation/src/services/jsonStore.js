'use strict';
/**
 * 小型 JSON 存档通用件（v240 审查修复批，2027-01-01 架构工位 P1「非原子写 + 损坏即 fail-open」）：
 *   writeJsonAtomic(file, data) —— tmp + rename 原子落盘（口径照 reservationStore：半截文件永不出现在正式路径）
 *   readJsonSafe(file)          —— 不存在→{ok:true,data:null}；解析成功→{ok:true,data}；
 *                                  JSON 语法损坏→原文件改名 `.corrupt-<时间戳>` 保留现场并返回 {ok:false,corrupt:true}；
 *                                  其它 fs 错误（EPERM/EBUSY，杀软扫描）原样上抛——不得把「瞬时读不到」当损坏。
 * 消费方自行决定损坏后的语义（permStore=fail-closed；specialSlotsStore=空清单+告警）。
 */
const fs = require('fs');
const path = require('path');

function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

function readJsonSafe(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf-8');
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return { ok: true, data: null };
    throw err;
  }
  try {
    return { ok: true, data: JSON.parse(text) };
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const quarantined = `${file}.corrupt-${stamp}`;
    try { fs.renameSync(file, quarantined); } catch { /* 改不动就留在原地（下次读取再试） */ }
    return { ok: false, corrupt: true, quarantined, error: err.message };
  }
}

module.exports = { writeJsonAtomic, readJsonSafe };
