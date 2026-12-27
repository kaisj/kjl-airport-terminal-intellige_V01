import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Garde-fou : les scripts npm documentés dans scripts/deploy-plugin.mjs
 * (en-tête + aide `--help`) et dans scripts/Build-Verify-Deploy-Bridge.ps1
 * doivent exister dans package.json et pointer vers des fichiers réels.
 */
describe('package.json scripts (Bridge deploy)', () => {
  const pkg = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  ) as { scripts?: Record<string, string> };
  const scripts = pkg.scripts ?? {};

  const expected: Array<[string, string]> = [
    ['deploy:plugin', 'node scripts/deploy-plugin.mjs'],
    ['deploy:plugin:tests', 'node scripts/deploy-plugin.mjs --tests-only'],
    ['plugin:verify-live', 'node scripts/deploy-plugin.mjs --verify-live'],
    ['plugin:inventory', 'node scripts/deploy-plugin.mjs --inventory'],
  ];

  it.each(expected)('defines "%s" -> "%s"', (name, command) => {
    expect(scripts[name]).toBe(command);
  });

  it('points every Bridge deploy script at an existing file', () => {
    for (const [name] of expected) {
      const command = scripts[name] ?? '';
      const entry = command.replace(/^node\s+/, '').split(/\s+/)[0];
      expect(entry, `${name} should target scripts/deploy-plugin.mjs`).toBe('scripts/deploy-plugin.mjs');
      expect(
        existsSync(new URL(`../${entry}`, import.meta.url)),
        `${name} target file should exist`,
      ).toBe(true);
    }
  });

  it('keeps the core app scripts intact', () => {
    for (const name of ['dev', 'build', 'lint', 'test']) {
      expect(scripts[name], `missing core script ${name}`).toBeTruthy();
    }
  });
});

/**
 * Garde-fou chemins Bridge : les sources C# vivent dans autocad-bridge/
 * (pas autocad_plugin/). Un mauvais chemin ici fait échouer le déploiement
 * avec MSB1009 (« le fichier projet n'existe pas ») alors qu'AutoCAD est
 * bien installé — vérifié le 27/12/2026 sur le PC Windows de l'utilisateur.
 */
describe('Bridge script paths (autocad-bridge)', () => {
  const scriptFiles = [
    'scripts/Build-Verify-Deploy-Bridge.ps1',
    'scripts/deploy-plugin.mjs',
    'scripts/Verify-Bridge-Live.ps1',
    'backend/autocad_inventory.py',
    'backend/bridge_verifier.py',
  ];

  it.each(scriptFiles)('%s does not reference the legacy autocad_plugin folder', (file) => {
    const content = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    expect(content).not.toContain('autocad_plugin');
  });

  it('keeps the Bridge projects the scripts build/test at their real paths', () => {
    const realPaths = [
      'autocad-bridge/KJLAutomationStudioBridge/KJLAutomationStudioBridge.csproj',
      'autocad-bridge/KJLAutomationStudioBridge.Tests/KJLAutomationStudioBridge.Tests.csproj',
      'autocad-bridge/KJLAutomationStudioBridge/Tests/selftest.scr',
    ];
    for (const p of realPaths) {
      expect(existsSync(new URL(`../${p}`, import.meta.url)), `${p} should exist`).toBe(true);
    }
  });
});
