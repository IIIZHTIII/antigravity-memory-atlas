import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MemoryDatabase } from './db.js';
import type { EntityType } from '../shared/types.js';

export interface SyncReport {
  pluginsSynced: number;
  rulesSynced: number;
  artifactsSynced: number;
  relationsCreated: number;
  workspacesScanned: string[];
}

export interface HandoverSyncResult {
  synced: boolean;
  docEntityId: string | null;
  project: string;
  upsertedAtoms: number;
  mergedSimilar: number;
  archivedStale: number;
}

function sameNormalizedPath(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return false;
  const na = path.normalize(a.trim());
  const nb = path.normalize(b.trim());
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

export function isHandoverMarkdownPath(filePath: string): boolean {
  if (!filePath) return false;
  const base = path.basename(filePath.trim());
  if (!/\.md$/i.test(base)) return false;
  return base.includes('摘要') || base.includes('交接');
}

function readTextSafe(filePath: string, maxChars = 16000): string {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0) return '';
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(Math.min(stat.size, maxChars * 3));
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    return buf.toString('utf-8', 0, bytesRead).slice(0, maxChars);
  } catch {
    return '';
  }
}

function extractMarkdownTitle(content: string, fallback: string): string {
  const m = content.match(/^#\s+(.+)$/m);
  if (m) return m[1].replace(/[`*_#]/g, '').trim().slice(0, 80);
  return fallback;
}

function extractBulletsAndHeadings(content: string, limit = 8): string[] {
  const bullets: string[] = [];
  const headings: string[] = [];
  const lines = content.split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (/^[-*]\s+/.test(line) && !/^[-*]\s+\[.\]/.test(line)) {
      const cleaned = line
        .replace(/^[-*]\s+/, '')
        .replace(/\*\*/g, '')
        .replace(/`/g, '')
        .trim();
      if (cleaned.length >= 10 && cleaned.length <= 220) {
        bullets.push(cleaned);
      }
    } else if (/^#{2,3}\s+/.test(line)) {
      const heading = line.replace(/^#{2,3}\s+/, '').replace(/[`*]/g, '').trim();
      if (heading.length >= 2 && heading.length <= 100) {
        headings.push(`章节：${heading}`);
      }
    }
  }
  // Prefer substantive bullet points over bare section titles
  const combined = [...bullets.slice(0, limit), ...headings];
  return combined.slice(0, limit);
}

function inferProjectFromText(filePath: string, _content: string): string {
  try {
    const normalized = path.normalize(filePath);
    const normSlash = normalized.replace(/\\/g, '/').toLowerCase();
    // Do not misroute ~/.gemini/antigravity/brain/<convId>/*.md artifacts into "Antigravity"
    if (normSlash.includes('/.gemini/antigravity/brain/')) {
      return '__global__';
    }
    const dirName = path.basename(path.dirname(normalized));
    if (dirName && dirName.length >= 2 && !/^[A-Za-z]:?$/.test(dirName) && dirName !== '.gemini') {
      return dirName;
    }
  } catch {
    // ignore
  }
  return '__global__';
}

function inferArtifactType(filePath: string, content: string): EntityType {
  const lower = `${filePath} ${content.slice(0, 600)}`.toLowerCase();
  if (lower.includes('paper') || lower.includes('literature') || lower.includes('framework') || lower.includes('xray')) {
    return 'paper';
  }
  if (lower.includes('agents.md') || lower.includes('gemini.md') || lower.includes('规则') || lower.includes('规范')) {
    return 'rule';
  }
  return 'artifact';
}

function ensureProjectHub(db: MemoryDatabase, projectName: string, summary: string, tags: string[]): string {
  const hub = db.upsertEntity({
    name: projectName,
    entityType: 'project',
    project: projectName,
    summary,
    importance: 5,
    status: 'pinned',
    source: 'sync',
    tags,
  });
  return hub.id;
}

/**
 * First-run seed derived strictly from real local Antigravity environment & workspace handover summaries.
 */
export function seedIfEmpty(db: MemoryDatabase, workspacePaths: string[] = []): void {
  if (db.getMeta('seeded_v1') === '1') return;

  ensureProjectHub(
    db,
    'Antigravity 工具链',
    'Antigravity 客户端规则、技能、插件配置与跨会话经验沉淀',
    ['antigravity', 'plugins']
  );

  syncAntigravityAssets(db, workspacePaths);
  db.setMeta('seeded_v1', '1');
}

function upsertDeduplicatedHandoverAtom(
  db: MemoryDatabase,
  params: {
    name: string;
    entityType: EntityType;
    project: string;
    summary: string;
    importance: number;
    status: 'active' | 'pinned';
    filePath: string;
    tags: string[];
    observations: string[];
  }
): { id: string; merged: boolean } {
  const exact = db.getEntityByName(params.name);
  if (exact) {
    const sameSrc = exact.source === 'sync' && sameNormalizedPath(exact.sourcePath, params.filePath);
    const ent = db.upsertEntity({
      id: exact.id,
      name: exact.name,
      entityType: sameSrc ? params.entityType : exact.entityType,
      project: params.project,
      summary: sameSrc ? params.summary : exact.summary || params.summary,
      importance: Math.max(exact.importance, params.importance),
      status: exact.status === 'pinned' ? 'pinned' : params.status,
      source: sameSrc ? 'sync' : exact.source,
      sourcePath: sameSrc ? params.filePath : exact.sourcePath,
      tags: Array.from(new Set([...exact.tags, ...params.tags])),
      observations: params.observations,
      replaceObservations: sameSrc,
    });
    return { id: ent.id, merged: false };
  }

  const similar = db.findSimilarEntities(params.name, `${params.summary} ${params.observations.join(' ')}`, {
    entityType: params.entityType,
    project: params.project,
    threshold: 0.66,
    limit: 3,
  });

  const matchedCandidate = similar.find((c) => {
    const sameSrc = c.entity.source === 'sync' && sameNormalizedPath(c.entity.sourcePath, params.filePath);
    return sameSrc ? c.similarity >= 0.66 : c.similarity >= 0.74;
  });

  if (matchedCandidate) {
    const target = matchedCandidate.entity;
    const sameSrc = target.source === 'sync' && sameNormalizedPath(target.sourcePath, params.filePath);
    const ent = db.upsertEntity({
      id: target.id,
      name: sameSrc ? params.name : target.name,
      entityType: sameSrc ? params.entityType : target.entityType,
      project: target.project || params.project,
      summary: sameSrc ? params.summary : target.summary || params.summary,
      importance: Math.max(target.importance, params.importance),
      status: target.status === 'pinned' ? 'pinned' : params.status,
      source: sameSrc ? 'sync' : target.source,
      sourcePath: sameSrc ? params.filePath : target.sourcePath,
      tags: Array.from(new Set([...target.tags, ...params.tags])),
      observations: sameSrc ? params.observations : [params.summary, ...params.observations].filter(Boolean),
      replaceObservations: sameSrc,
    });
    return { id: ent.id, merged: true };
  }

  const ent = db.upsertEntity({
    name: params.name,
    entityType: params.entityType,
    project: params.project,
    summary: params.summary,
    importance: params.importance,
    status: params.status,
    source: 'sync',
    sourcePath: params.filePath,
    tags: params.tags,
    observations: params.observations,
    replaceObservations: true,
  });
  return { id: ent.id, merged: false };
}

function applyInlineSupersedes(db: MemoryDatabase, newEntityId: string, rawText: string): void {
  const matches = rawText.matchAll(/(?:\[|（|\()(?:取代|替代|supersedes)[：:]\s*([^\]）)]+)(?:\]|）|\))/gi);
  for (const m of matches) {
    const targets = m[1]
      .split(/[、,，;；]/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const oldName of targets) {
      try {
        db.supersedeEntity(newEntityId, oldName, '交接摘要演进取代旧结论');
      } catch {
        // ignore if old node doesn't exist
      }
    }
  }
}

function ingestHandoverInsights(
  db: MemoryDatabase,
  filePath: string,
  docEntityId?: string | null
): { touchedIds: Set<string>; upsertedAtoms: number; mergedSimilar: number } {
  const touchedIds = new Set<string>();
  let upsertedAtoms = 0;
  let mergedSimilar = 0;

  const text = readTextSafe(filePath, 20000);
  if (!text) return { touchedIds, upsertedAtoms, mergedSimilar };
  const project = inferProjectFromText(filePath, text);
  const projectHubName = project === 'Antigravity' ? 'Antigravity 工具链' : project;

  ensureProjectHub(
    db,
    projectHubName,
    `${projectHubName} 项目主线与关键成果汇总`,
    [project.toLowerCase()]
  );

  const docTitle = extractMarkdownTitle(text, path.basename(filePath, '.md'));
  const docTarget = docEntityId || db.resolveEntityId(docTitle);

  // Parse pitfalls section if present (keep as active leaves attached to handover doc/hub, NOT auto-pinned!)
  const pitfallMatch = text.match(/##\s*[^\n]*(?:踩坑|避坑|坑点)[^\n]*\n([\s\S]*?)(?=\n##\s|$)/);
  if (pitfallMatch) {
    const lines = pitfallMatch[1]
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^[-*]\s+\*\*/.test(l));
    for (const line of lines.slice(0, 6)) {
      const m = line.match(/^[-*]\s+\*\*(.+?)\*\*[：:]\s*(.+)$/);
      if (!m) continue;
      const title = m[1].replace(/`/g, '').trim();
      const body = m[2].trim();
      const res = upsertDeduplicatedHandoverAtom(db, {
        name: title,
        entityType: 'pitfall',
        project: projectHubName,
        summary: body.slice(0, 180),
        importance: 3,
        status: 'active',
        filePath,
        tags: ['避坑', projectHubName],
        observations: [body],
      });
      touchedIds.add(res.id);
      upsertedAtoms++;
      if (res.merged) mergedSimilar++;
      applyInlineSupersedes(db, res.id, line);
      try {
        db.upsertRelation({
          from: res.id,
          to: docTarget || projectHubName,
          relationType: docTarget ? 'DOCUMENTS' : 'PART_OF',
          weight: 0.78,
          description: docTarget ? '源自交接摘要避坑记录' : '项目关键避坑记录',
        });
      } catch {
        // ignore
      }
    }
  }

  // Atomic section chunking: split substantive ### subsections into atomic decision/paper nodes
  const subSections = text.split(/\n(?=###\s+)/);
  for (const rawSec of subSections.slice(1)) {
    // Stop cleanly before the next ## level-2 heading so later sections never bleed in
    const sec = rawSec.split(/\n#{1,2}\s+/)[0];
    const headerMatch = sec.match(/^###\s+(.+)/);
    if (!headerMatch) continue;
    const rawHeading = headerMatch[1].replace(/[`*]/g, '').trim();
    const cleanHeading = rawHeading
      .replace(/^(?:\d+(?:\.\d+)*\.?\s+|[A-Za-z][.、)]\s+|[一二三四五六七八九十]+[、.．]\s*)/, '')
      .replace(/(?:\[|（|\()(?:取代|替代|supersedes)[：:][^\]）)]+(?:\]|）|\))/gi, '')
      .trim();
    if (cleanHeading.length < 3 || cleanHeading.length > 72) continue;
    if (/^(?:下一步|待办|next steps|状态|目录|附录|原始日志|回查索引|文件清单|产物清单|关键文件|支线.*文件|部署与环境拓扑)/i.test(cleanHeading)) continue;

    const bodyLines = sec
      .split(/\r?\n/)
      .slice(1)
      .map((l) => l.trim())
      .filter((l) => /^[-*\d.]+\s+/.test(l))
      .map((l) => l.replace(/^[-*\d.]+\s+/, '').replace(/\*\*/g, '').replace(/`/g, '').trim())
      .filter((l) => l.length >= 12 && l.length <= 240);

    if (bodyLines.length < 2) continue;

    const isPaperSec = /论文|超图|实验|hyper|rag|方法|基线|模块/i.test(cleanHeading + ' ' + bodyLines[0]);
    const isPitfallSec = /坑|报错|乱码|失败|红线|冲突/i.test(cleanHeading);
    const eType: EntityType = isPitfallSec ? 'pitfall' : isPaperSec ? 'paper' : 'decision';

    const res = upsertDeduplicatedHandoverAtom(db, {
      name: cleanHeading,
      entityType: eType,
      project: projectHubName,
      summary: bodyLines[0].slice(0, 175),
      importance: 4,
      status: 'active',
      filePath,
      tags: ['原子摘要', projectHubName],
      observations: bodyLines.slice(0, 6),
    });
    touchedIds.add(res.id);
    upsertedAtoms++;
    if (res.merged) mergedSimilar++;
    applyInlineSupersedes(db, res.id, sec);

    try {
      db.upsertRelation({
        from: res.id,
        to: projectHubName,
        relationType: 'PART_OF',
        weight: 0.84,
        description: '交接摘要拆解出的原子决策/知识节点',
      });
    } catch {
      // ignore
    }
    try {
      if (docTarget) {
        db.upsertRelation({
          from: res.id,
          to: docTarget,
          relationType: 'DOCUMENTS',
          weight: 0.72,
          description: '源自交接摘要小节',
        });
      }
    } catch {
      // ignore
    }
  }

  return { touchedIds, upsertedAtoms, mergedSimilar };
}

/**
 * Deduplicated, source-anchored sync for a single handover/summary Markdown file.
 * Safe to invoke directly from PostToolUse hooks in <20ms as well as full workspace scans.
 */
export function syncHandoverFile(db: MemoryDatabase, filePath: string): HandoverSyncResult {
  const fullPath = path.normalize(filePath.trim());
  const content = readTextSafe(fullPath, 20000);
  if (content.length < 80) {
    return { synced: false, docEntityId: null, project: '__global__', upsertedAtoms: 0, mergedSimilar: 0, archivedStale: 0 };
  }

  const projRaw = inferProjectFromText(fullPath, content);
  const projectHubName = projRaw === 'Antigravity' ? 'Antigravity 工具链' : projRaw;
  if (projectHubName !== '__global__') {
    ensureProjectHub(db, projectHubName, `${projectHubName} 工作区与交接沉淀`, [projectHubName]);
  }

  const existingBySource = db.getEntitiesBySourcePath(fullPath);
  const existingMainDoc = existingBySource.find(
    (e) => e.entityType === 'artifact' && e.tags.includes('handover')
  );

  const fileName = path.basename(fullPath);
  const parentName = path.basename(path.dirname(fullPath));
  const title = extractMarkdownTitle(content, fileName.replace(/\.md$/i, ''));
  const obs = extractBulletsAndHeadings(content, 8);
  const isSummary = fileName.includes('摘要');

  const docEnt = db.upsertEntity({
    id: existingMainDoc?.id,
    name: title,
    entityType: 'artifact',
    project: projectHubName,
    summary: `工作区核心交接摘要 (${parentName}/${fileName})`,
    importance: isSummary ? 5 : 3,
    status: isSummary ? 'pinned' : 'active',
    source: 'sync',
    sourcePath: fullPath,
    tags: ['handover', parentName],
    observations: obs,
    replaceObservations: true,
  });

  if (projectHubName !== '__global__') {
    try {
      db.upsertRelation({
        from: docEnt.id,
        to: projectHubName,
        relationType: 'DOCUMENTS',
        weight: 0.9,
        description: '工作区交接摘要与文档',
      });
    } catch {
      // ignore
    }

    // Prevent older handover files in the same project from monopolizing SessionStart pinned slots
    if (docEnt.status === 'pinned') {
      const siblingPinnedHandovers = db
        .getAllEntities()
        .filter(
          (e) =>
            e.id !== docEnt.id &&
            e.project === projectHubName &&
            e.entityType === 'artifact' &&
            e.status === 'pinned' &&
            e.tags.includes('handover') &&
            !sameNormalizedPath(e.sourcePath, fullPath)
        );
      for (const oldDoc of siblingPinnedHandovers) {
        db.upsertEntity({
          id: oldDoc.id,
          name: oldDoc.name,
          status: 'active',
          importance: 3,
          source: oldDoc.source,
        });
      }
    }
  }

  const insights = ingestHandoverInsights(db, fullPath, docEnt.id);

  // Archive stale sync-only child nodes that were deleted/rewritten out of this handover file
  let archivedStale = 0;
  for (const prev of existingBySource) {
    if (prev.id === docEnt.id) continue;
    if (prev.source === 'sync' && prev.status !== 'archived' && !insights.touchedIds.has(prev.id)) {
      db.upsertEntity({
        id: prev.id,
        name: prev.name,
        status: 'archived',
        source: 'sync',
      });
      archivedStale++;
    }
  }

  return {
    synced: true,
    docEntityId: docEnt.id,
    project: projectHubName,
    upsertedAtoms: insights.upsertedAtoms,
    mergedSimilar: insights.mergedSimilar,
    archivedStale,
  };
}

export function syncAntigravityAssets(db: MemoryDatabase, workspacePaths: string[] = []): SyncReport {
  const home = os.homedir();
  const pluginsRoot = path.join(home, '.gemini', 'config', 'plugins');
  const brainRoot = path.join(home, '.gemini', 'antigravity', 'brain');

  const report: SyncReport = {
    pluginsSynced: 0,
    rulesSynced: 0,
    artifactsSynced: 0,
    relationsCreated: 0,
    workspacesScanned: [],
  };

  const agyHubId = ensureProjectHub(
    db,
    'Antigravity 工具链',
    'Antigravity 桌面客户端、全局插件、规则系统与工作流基础设施',
    ['antigravity', 'mcp', 'plugins']
  );

  // 1. Scan ~/.gemini/config/plugins/*
  if (fs.existsSync(pluginsRoot)) {
    const dirs = fs.readdirSync(pluginsRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
    for (const dir of dirs) {
      const pDir = path.join(pluginsRoot, dir.name);
      const manifestPath = path.join(pDir, 'plugin.json');
      if (!fs.existsSync(manifestPath)) continue;

      let manifest: { name?: string; displayName?: string; description?: string; version?: string } = {};
      try {
        const raw = fs.readFileSync(manifestPath, 'utf-8');
        // Strip simple line comments for JSONC safety
        manifest = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ''));
      } catch {
        continue;
      }

      const pluginName = manifest.displayName || manifest.name || dir.name;
      const skillsDir = path.join(pDir, 'skills');
      const skillNames: string[] = [];
      if (fs.existsSync(skillsDir)) {
        try {
          for (const sd of fs.readdirSync(skillsDir, { withFileTypes: true })) {
            if (sd.isDirectory() && fs.existsSync(path.join(skillsDir, sd.name, 'SKILL.md'))) {
              skillNames.push(sd.name);
            }
          }
        } catch {
          // ignore
        }
      }

      const observations: string[] = [];
      if (manifest.version) observations.push(`版本：v${manifest.version}`);
      if (skillNames.length > 0) {
        observations.push(
          `包含技能 (${skillNames.length})：${skillNames.slice(0, 12).join(', ')}${skillNames.length > 12 ? ' 等' : ''}`
        );
      }

      const pluginEnt = db.upsertEntity({
        name: `插件: ${pluginName}`,
        entityType: 'tool',
        project: 'Antigravity 工具链',
        summary: (manifest.description || `Antigravity 全局插件 ${dir.name}`).slice(0, 220),
        importance: ['memory-atlas', 'context-ring', 'usage-pulse'].includes(dir.name)
          ? 4
          : 3,
        status: 'active',
        source: 'sync',
        sourcePath: manifestPath,
        tags: ['plugin', dir.name],
        observations,
        replaceObservations: true,
      });
      report.pluginsSynced++;

      try {
        db.upsertRelation({
          from: pluginEnt.id,
          to: agyHubId,
          relationType: 'PART_OF',
          weight: 0.8,
          description: '全局安装的 Antigravity 插件',
        });
        report.relationsCreated++;
      } catch {
        // ignore
      }

      // Check rules/AGENTS.md inside plugin
      const rulePath = path.join(pDir, 'rules', 'AGENTS.md');
      if (fs.existsSync(rulePath)) {
        const ruleText = readTextSafe(rulePath, 10000);
        if (ruleText) {
          const ruleTitle = extractMarkdownTitle(ruleText, `${pluginName} 全局规则`);
          const ruleObs = extractBulletsAndHeadings(ruleText, 8);
          const ruleEnt = db.upsertEntity({
            name: ruleTitle,
            entityType: 'rule',
            project: 'Antigravity 工具链',
            summary: `来自插件 ${dir.name} 的全局常驻行为规范`,
            importance: 4,
            status: 'active',
            source: 'sync',
            sourcePath: rulePath,
            tags: ['rule', dir.name],
            observations: ruleObs,
            replaceObservations: true,
          });
          report.rulesSynced++;

          try {
            db.upsertRelation({
              from: ruleEnt.id,
              to: pluginEnt.id,
              relationType: 'GOVERNS',
              weight: 0.9,
              description: '由插件注入的全局规则',
            });
            report.relationsCreated++;
          } catch {
            // ignore
          }

          
        }
      }
    }
  }

  // 2. Scan top-level Markdown artifacts in ~/.gemini/antigravity/brain/<convId>/*.md
  if (fs.existsSync(brainRoot)) {
    const convDirs = fs.readdirSync(brainRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
    for (const cDir of convDirs) {
      const fullConv = path.join(brainRoot, cDir.name);
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(fullConv, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const f of entries) {
        if (!f.isFile() || !f.name.endsWith('.md')) continue;
        const fullPath = path.join(fullConv, f.name);
        const content = readTextSafe(fullPath, 12000);
        if (content.length < 100) continue;

        const projRaw = inferProjectFromText(fullPath, content);
        const projectHubName = projRaw === 'Antigravity' ? 'Antigravity 工具链' : projRaw;
        if (projectHubName !== '__global__') {
          ensureProjectHub(db, projectHubName, `${projectHubName} 相关研究与工程沉淀`, [projectHubName]);
        }

        const title = extractMarkdownTitle(content, f.name.replace(/\.md$/i, ''));
        const eType = inferArtifactType(fullPath, content);
        const obs = extractBulletsAndHeadings(content, 6);

        const artEnt = db.upsertEntity({
          name: title,
          entityType: eType,
          project: projectHubName,
          summary: `会话 Artifact (${f.name})`,
          importance: eType === 'paper' ? 4 : 3,
          status: 'active',
          source: 'sync',
          sourcePath: fullPath,
          tags: ['artifact', projectHubName !== '__global__' ? projectHubName : 'general'],
          observations: obs,
          replaceObservations: true,
        });
        report.artifactsSynced++;

        if (projectHubName !== '__global__') {
          try {
            db.upsertRelation({
              from: artEnt.id,
              to: projectHubName,
              relationType: 'DOCUMENTS',
              weight: 0.78,
              description: '关联项目文档与分析报告',
            });
            report.relationsCreated++;
          } catch {
            // ignore
          }
        }
      }
    }
  }

  // 3. Scan workspace root markdown handover summaries & AGENTS/GEMINI files
  const scanRoots = Array.from(
    new Set(
      [...workspacePaths]
        .filter(Boolean)
        .map((p) => path.normalize(p))
        .filter((p) => fs.existsSync(p))
    )
  );

  for (const root of scanRoots) {
    report.workspacesScanned.push(root);
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const f of entries) {
      if (!f.isFile() || !f.name.endsWith('.md')) continue;
      if (
        !f.name.includes('摘要') &&
        !f.name.includes('交接') &&
        !/^(AGENTS|GEMINI|README|CLAUDE)\.md$/i.test(f.name)
      ) {
        continue;
      }

      const fullPath = path.join(root, f.name);
      if (isHandoverMarkdownPath(fullPath)) {
        const res = syncHandoverFile(db, fullPath);
        if (res.synced) {
          report.artifactsSynced++;
          report.relationsCreated++;
        }
        continue;
      }

      const content = readTextSafe(fullPath, 16000);
      if (content.length < 80) continue;

      const projRaw = inferProjectFromText(fullPath, content);
      const projectHubName = projRaw === 'Antigravity' ? 'Antigravity 工具链' : projRaw;
      if (projectHubName !== '__global__') {
        ensureProjectHub(db, projectHubName, `${projectHubName} 工作区与交接沉淀`, [projectHubName]);
      }

      const existingDoc = db
        .getEntitiesBySourcePath(fullPath)
        .find((e) => e.entityType === 'artifact');
      const title = extractMarkdownTitle(content, f.name.replace(/\.md$/i, ''));
      const obs = extractBulletsAndHeadings(content, 8);
      const docEnt = db.upsertEntity({
        id: existingDoc?.id,
        name: title,
        entityType: 'artifact',
        project: projectHubName,
        summary: `工作区核心文档 (${path.basename(root)}/${f.name})`,
        importance: 3,
        status: 'active',
        source: 'sync',
        sourcePath: fullPath,
        tags: ['handover', path.basename(root)],
        observations: obs,
        replaceObservations: true,
      });
      report.artifactsSynced++;

      if (projectHubName !== '__global__') {
        try {
          db.upsertRelation({
            from: docEnt.id,
            to: projectHubName,
            relationType: 'DOCUMENTS',
            weight: 0.9,
            description: '工作区交接摘要与文档',
          });
          report.relationsCreated++;
        } catch {
          // ignore
        }
      }
    }
  }

  // 4. Cross-link semantic co-occurrences across entities (lightweight graph enrichment)
  const entities = db.getAllEntities();
  for (const src of entities) {
    if (src.entityType === 'project') continue;
    const blob = `${src.summary} ${src.observations.map((o) => o.content).join(' ')}`.toLowerCase();
    for (const tgt of entities) {
      if (src.id === tgt.id || tgt.entityType === 'project') continue;
      const needle = tgt.name.replace(/^插件:\s*/, '').toLowerCase();
      if (needle.length < 4) continue;
      if (blob.includes(needle)) {
        try {
          db.upsertRelation({
            from: src.id,
            to: tgt.id,
            relationType: 'RELATES_TO',
            weight: 0.55,
            description: '内容语义交叉引用',
          });
          report.relationsCreated++;
        } catch {
          // ignore
        }
      }
    }
  }

  db.logActivity(
    'sync',
    null,
    'Antigravity Sync',
    `同步 ${report.pluginsSynced} 插件 · ${report.rulesSynced} 规则 · ${report.artifactsSynced} 文档`
  );

  return report;
}

