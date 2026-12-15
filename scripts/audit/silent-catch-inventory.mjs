#!/usr/bin/env node
/**
 * silent-catch-inventory.mjs — Inventory & ratchet gate untuk silent catch
 * dan HTTP 500 catch tanpa log di backend (`src/`) & frontend (`packages/admin-dashboard/src/`).
 *
 * Penggunaan:
 *   node scripts/audit/silent-catch-inventory.mjs [--write-baseline] [--check] [--json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { listTsFiles, parseTsFile } from '../reuse/lib/ast.mjs';
import { ROOT_DIR, toRelative } from '../reuse/lib/paths.mjs';

const BASELINE_PATH = path.join(ROOT_DIR, 'scripts', 'audit', 'silent-catch-baseline.json');
const SAFE_CATCH_OK_RE = /safe-catch-ok\s*:/;
const ROUTE_LOGGER_RE =
  /\b(console\.(error|warn)|logRouteError|sendInternalError|logBestEffortError|appendLog|request\.log\.(error|warn|fatal)|reply\.log\.(error|warn|fatal)|fastify\.log\.(error|warn|fatal))\b/;

function hasSafeCatchAnnotation(sourceText, sourceFile, node) {
  const start = node.getFullStart();
  const end = node.getEnd();
  const snippet = sourceText.slice(start, end);
  if (SAFE_CATCH_OK_RE.test(snippet)) return true;

  const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  const lines = sourceText.split(/\r?\n/);
  const prevLine = line > 0 ? lines[line - 1] : '';
  const currLine = lines[line] || '';
  return SAFE_CATCH_OK_RE.test(prevLine) || SAFE_CATCH_OK_RE.test(currLine);
}

function isEmptyPromiseCatchArg(fnNode) {
  if (!fnNode) return false;
  if (ts.isArrowFunction(fnNode) || ts.isFunctionExpression(fnNode)) {
    if (ts.isBlock(fnNode.body)) {
      return fnNode.body.statements.length === 0;
    }
  }
  return false;
}

function scanFile(relPath) {
  const sourceFile = parseTsFile(relPath);
  const sourceText = sourceFile.getFullText();
  const isRouteFile = relPath.startsWith('src/routes/');

  let silentCatch = 0;
  let unlogged500 = 0;

  function visit(node) {
    if (ts.isCatchClause(node)) {
      if (node.block.statements.length === 0) {
        if (!hasSafeCatchAnnotation(sourceText, sourceFile, node)) {
          silentCatch += 1;
        }
      } else if (isRouteFile) {
        const blockText = node.block.getText(sourceFile);
        if (/\bstatus\(\s*500\s*\)/.test(blockText) && !ROUTE_LOGGER_RE.test(blockText)) {
          unlogged500 += 1;
        }
      }
    } else if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'catch' &&
      node.arguments.length >= 1 &&
      isEmptyPromiseCatchArg(node.arguments[0])
    ) {
      if (!hasSafeCatchAnnotation(sourceText, sourceFile, node)) {
        silentCatch += 1;
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return { silentCatch, unlogged500 };
}

export function buildInventory() {
  const backendFiles = listTsFiles('src', {
    exclude: ['src/scripts', 'src/cli', 'src/landing/public'],
  });
  const frontendFiles = fs.existsSync(path.join(ROOT_DIR, 'packages/admin-dashboard/src'))
    ? listTsFiles('packages/admin-dashboard/src', { exclude: [] })
    : [];

  const allFiles = [...backendFiles, ...frontendFiles].map(toRelative).sort();
  const files = {};
  const totals = {
    backendSilentCatch: 0,
    frontendSilentCatch: 0,
    unlogged500: 0,
  };

  for (const relPath of allFiles) {
    const counts = scanFile(relPath);
    if (counts.silentCatch > 0 || counts.unlogged500 > 0) {
      files[relPath] = counts;
      if (relPath.startsWith('packages/admin-dashboard/')) {
        totals.frontendSilentCatch += counts.silentCatch;
      } else {
        totals.backendSilentCatch += counts.silentCatch;
      }
      totals.unlogged500 += counts.unlogged500;
    }
  }

  return {
    version: 1,
    totals,
    files,
  };
}

function checkAgainstBaseline(current, baseline) {
  const violations = [];
  const baseFiles = baseline.files || {};

  for (const [filePath, counts] of Object.entries(current.files)) {
    const prev = baseFiles[filePath] || { silentCatch: 0, unlogged500: 0 };
    if (counts.silentCatch > (prev.silentCatch || 0)) {
      violations.push(
        `${filePath}: silentCatch naik ${prev.silentCatch || 0} -> ${counts.silentCatch} (tambahkan logger atau '// safe-catch-ok: alasan')`
      );
    }
    if (counts.unlogged500 > (prev.unlogged500 || 0)) {
      violations.push(
        `${filePath}: unlogged500 naik ${prev.unlogged500 || 0} -> ${counts.unlogged500}`
      );
    }
  }

  const prevTotals = baseline.totals || {};
  if (current.totals.backendSilentCatch > (prevTotals.backendSilentCatch || 0)) {
    violations.push(
      `Total backendSilentCatch naik ${prevTotals.backendSilentCatch || 0} -> ${current.totals.backendSilentCatch}`
    );
  }
  if (current.totals.frontendSilentCatch > (prevTotals.frontendSilentCatch || 0)) {
    violations.push(
      `Total frontendSilentCatch naik ${prevTotals.frontendSilentCatch || 0} -> ${current.totals.frontendSilentCatch}`
    );
  }
  if (current.totals.unlogged500 > (prevTotals.unlogged500 || 0)) {
    violations.push(
      `Total unlogged500 naik ${prevTotals.unlogged500 || 0} -> ${current.totals.unlogged500}`
    );
  }

  return violations;
}

function main() {
  const args = new Set(process.argv.slice(2));
  const inventory = buildInventory();

  if (args.has('--write-baseline')) {
    fs.writeFileSync(BASELINE_PATH, JSON.stringify(inventory, null, 2) + '\n', 'utf8');
    console.log(
      `[SILENT-CATCH] Baseline ditulis ke ${toRelative(BASELINE_PATH)}:`,
      JSON.stringify(inventory.totals)
    );
    return;
  }

  if (args.has('--json')) {
    console.log(JSON.stringify(inventory, null, 2));
    return;
  }

  if (args.has('--check')) {
    if (!fs.existsSync(BASELINE_PATH)) {
      console.error(`[SILENT-CATCH] FAIL: Baseline tidak ditemukan di ${toRelative(BASELINE_PATH)}`);
      process.exit(1);
    }
    const baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
    const violations = checkAgainstBaseline(inventory, baseline);
    if (violations.length > 0) {
      for (const v of violations) console.error(`[SILENT-CATCH] FAIL: ${v}`);
      process.exit(1);
    }
    console.log(
      `[SILENT-CATCH] PASS: backend=${inventory.totals.backendSilentCatch}/${baseline.totals.backendSilentCatch}, frontend=${inventory.totals.frontendSilentCatch}/${baseline.totals.frontendSilentCatch}, unlogged500=${inventory.totals.unlogged500}/${baseline.totals.unlogged500}`
    );
    return;
  }

  console.log('[SILENT-CATCH] Totals:', JSON.stringify(inventory.totals));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
