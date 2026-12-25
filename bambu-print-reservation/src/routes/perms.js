'use strict';

// v220 权限管理端点（admin）：打印机分组 + 人员授权的 CRUD。
// 数据落 perm-groups.json；语义见 services/permStore.js。

const express = require('express');
const router = express.Router();
const { requireUser } = require('../auth');
const permStore = require('../services/permStore');

router.get('/', requireUser('admin'), (req, res) => {
  res.json({ groups: permStore.groups(), grants: permStore.grants(), kinds: permStore.KINDS });
});

router.post('/group', requireUser('admin'), (req, res) => {
  try {
    res.json(permStore.setGroup(req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/group/delete', requireUser('admin'), (req, res) => {
  try {
    res.json(permStore.deleteGroup((req.body || {}).id));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/grant', requireUser('admin'), (req, res) => {
  try {
    res.json(permStore.setGrant(req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/grant/delete', requireUser('admin'), (req, res) => {
  try {
    const { username, target } = req.body || {};
    res.json(permStore.deleteGrant(username, target));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

module.exports = router;
