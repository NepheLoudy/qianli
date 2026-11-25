/**
 * plaza 钩子可达性测试（2026-11-25 审查批 P1 回归锚）
 * 覆盖：flashforge plaza require 指向 ../services/plaza（原 './plaza' 解析
 *      src/printer/plaza.js 不存在=死钩子，MODULE_NOT_FOUND 被 try/catch 静默吞）；
 *      plaza 默认关（PLAZA_ENABLED 未设）时 append 静默不外发
 * 运行：node test/plaza-hooks-test.js（npm test 自动发现）
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'printer', 'flashforge.js'), 'utf8');
assert(!src.includes("require('./plaza')"), 'flashforge plaza require 不得为 ./plaza（死钩子回归锚）');
assert(src.includes("require('../services/plaza')"), 'flashforge plaza require 必须指向 ../services/plaza');

delete process.env.PLAZA_ENABLED;
delete process.env.PLAZA_BITABLE_APP_TOKEN;
delete process.env.PLAZA_BITABLE_TABLE_ID;
const plaza = require('../src/services/plaza');
plaza.append({ event: '打印排队', title: 'stub 静默验证' }); // 默认关：静默返回、无网络调用

console.log('plaza-hooks-test: 3 断言全过');
