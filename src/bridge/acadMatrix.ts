/**
 * KJL AutoCAD Multi-Version Build & Compatibility Matrix (2015–2027 / R20–R26)
 * Exact protocol identity aligned with KJL_CADWORKFOLOW2_-ULTIMATE-2027_V4_GM
 * and autocad-bridge/KJLAutomationStudioBridge/Core/BridgeContracts.cs.
 */

export interface AcadRelease {
  year: number;
  series: string;
  seriesNum: number;
  family: 'R20' | 'R21' | 'R22' | 'R23' | 'R24' | 'R25' | 'R26';
  familyFolder: string;
  tfm: 'net45' | 'net46' | 'net47' | 'net48' | 'net8.0-windows' | 'net10.0-windows';
  runtimeLabel: string;
  nugetVersion: string;
  dwgFormat: string;
  arch: string;
  ide: string;
  binaryBreak: boolean;
  breakLabel?: string;
  defaultPath: string;
  badgeColor: string;
  notes: string;
}

export const ACAD_RELEASES: AcadRelease[] = [
  {
    year: 2015, series: 'R20.0', seriesNum: 20.0, family: 'R20', familyFolder: 'R20_net45',
    tfm: 'net45', runtimeLabel: '.NET 4.5', nugetVersion: '20.0.0', dwgFormat: 'DWG 2013',
    arch: 'x64 (x86 legacy)', ide: 'VS 2012+ / RefAsm', binaryBreak: true, breakLabel: 'Base R20',
    defaultPath: 'C:\\Program Files\\Autodesk\\AutoCAD 2015\\acad.exe', badgeColor: '#F59E0B',
    notes: 'Base R20 sous .NET Framework 4.5. Protégé par #if LEGACY_NET45.',
  },
  {
    year: 2016, series: 'R20.1', seriesNum: 20.1, family: 'R20', familyFolder: 'R20_net45',
    tfm: 'net45', runtimeLabel: '.NET 4.5', nugetVersion: '20.1.0', dwgFormat: 'DWG 2013',
    arch: 'x64 (x86 legacy)', ide: 'VS 2012+ / RefAsm', binaryBreak: false,
    defaultPath: 'C:\\Program Files\\Autodesk\\AutoCAD 2016\\acad.exe', badgeColor: '#F59E0B',
    notes: 'Compatible binaire avec R20.0 (2015). SECURELOAD actif sur %APPDATA%\\Autodesk\\ApplicationPlugins.',
  },
  {
    year: 2017, series: 'R21.0', seriesNum: 21.0, family: 'R21', familyFolder: 'R21_net46',
    tfm: 'net46', runtimeLabel: '.NET 4.6', nugetVersion: '21.0.2', dwgFormat: 'DWG 2013',
    arch: 'x64 (x86 legacy)', ide: 'VS 2015+ / RefAsm', binaryBreak: true, breakLabel: 'Rupture R21',
    defaultPath: 'C:\\Program Files\\Autodesk\\AutoCAD 2017\\acad.exe', badgeColor: '#F97316',
    notes: 'Rupture binaire avec R20 et passage à .NET Framework 4.6.',
  },
  {
    year: 2018, series: 'R22.0', seriesNum: 22.0, family: 'R22', familyFolder: 'R22_net46',
    tfm: 'net46', runtimeLabel: '.NET 4.6', nugetVersion: '22.0.0', dwgFormat: 'DWG 2018',
    arch: 'x64 (x86 legacy)', ide: 'VS 2015+ / RefAsm', binaryBreak: true, breakLabel: 'DWG 2018',
    defaultPath: 'C:\\Program Files\\Autodesk\\AutoCAD 2018\\acad.exe', badgeColor: '#F97316',
    notes: 'Rupture binaire R22 (nouveau format DWG 2018). DLL AutoCAD 22.0 distincte.',
  },
  {
    year: 2019, series: 'R23.0', seriesNum: 23.0, family: 'R23', familyFolder: 'R23_net47',
    tfm: 'net47', runtimeLabel: '.NET 4.7', nugetVersion: '23.0.0', dwgFormat: 'DWG 2018',
    arch: 'x64 (x86 legacy)', ide: 'VS 2017+ / RefAsm', binaryBreak: true, breakLabel: 'Rupture R23',
    defaultPath: 'C:\\Program Files\\Autodesk\\AutoCAD 2019\\acad.exe', badgeColor: '#0EA5E9',
    notes: 'Rupture binaire R23, passage à .NET Framework 4.7. Dernière édition 32 bits.',
  },
  {
    year: 2020, series: 'R23.1', seriesNum: 23.1, family: 'R23', familyFolder: 'R23_net47',
    tfm: 'net47', runtimeLabel: '.NET 4.7', nugetVersion: '23.1.0', dwgFormat: 'DWG 2018',
    arch: 'x64 uniquement', ide: 'VS 2017+ / RefAsm', binaryBreak: false,
    defaultPath: 'C:\\Program Files\\Autodesk\\AutoCAD 2020\\acad.exe', badgeColor: '#0EA5E9',
    notes: 'Compatible binaire avec R23.0 (2019). Première version exclusivement 64 bits.',
  },
  {
    year: 2021, series: 'R24.0', seriesNum: 24.0, family: 'R24', familyFolder: 'R24_net48',
    tfm: 'net48', runtimeLabel: '.NET 4.8', nugetVersion: '24.0.0', dwgFormat: 'DWG 2018',
    arch: 'x64 uniquement', ide: 'VS 2019 / 2022', binaryBreak: true, breakLabel: 'Rupture R24',
    defaultPath: 'C:\\Program Files\\Autodesk\\AutoCAD 2021\\acad.exe', badgeColor: '#06B6D4',
    notes: 'Ouvre la famille binaire R24 (2021–2024) sous .NET Framework 4.8.',
  },
  {
    year: 2022, series: 'R24.1', seriesNum: 24.1, family: 'R24', familyFolder: 'R24_net48',
    tfm: 'net48', runtimeLabel: '.NET 4.8', nugetVersion: '24.1.51000', dwgFormat: 'DWG 2018',
    arch: 'x64 uniquement', ide: 'VS 2019 / 2022', binaryBreak: false,
    defaultPath: 'C:\\Program Files\\Autodesk\\AutoCAD 2022\\acad.exe', badgeColor: '#06B6D4',
    notes: 'Partage le binaire R24_net48 en stratégie Par famille.',
  },
  {
    year: 2023, series: 'R24.2', seriesNum: 24.2, family: 'R24', familyFolder: 'R24_net48',
    tfm: 'net48', runtimeLabel: '.NET 4.8', nugetVersion: '24.2.0', dwgFormat: 'DWG 2018',
    arch: 'x64 uniquement', ide: 'VS 2022', binaryBreak: false,
    defaultPath: 'C:\\Program Files\\Autodesk\\AutoCAD 2023\\acad.exe', badgeColor: '#06B6D4',
    notes: 'Compatible R24.0–R24.1. BridgeJson zéro dépendance (pas de conflit Newtonsoft.Json).',
  },
  {
    year: 2024, series: 'R24.3', seriesNum: 24.3, family: 'R24', familyFolder: 'R24_net48',
    tfm: 'net48', runtimeLabel: '.NET 4.8', nugetVersion: '24.3.20', dwgFormat: 'DWG 2018',
    arch: 'x64 uniquement', ide: 'VS 2022', binaryBreak: false,
    defaultPath: 'C:\\Program Files\\Autodesk\\AutoCAD 2024\\acad.exe', badgeColor: '#06B6D4',
    notes: 'Dernière version AutoCAD sur .NET Framework 4.8.',
  },
  {
    year: 2025, series: 'R25.0', seriesNum: 25.0, family: 'R25', familyFolder: 'R25_net8',
    tfm: 'net8.0-windows', runtimeLabel: '.NET 8.0', nugetVersion: '25.0.1', dwgFormat: 'DWG 2018',
    arch: 'x64 uniquement', ide: 'VS 2022 17.8+ / .NET 8 SDK', binaryBreak: true, breakLabel: 'Saut .NET 8',
    defaultPath: 'C:\\Program Files\\Autodesk\\AutoCAD 2025\\acad.exe', badgeColor: '#8B5CF6',
    notes: 'Migration majeure vers .NET 8.0 (net8.0-windows / UseWPF / EnableDynamicLoading).',
  },
  {
    year: 2026, series: 'R25.1', seriesNum: 25.1, family: 'R25', familyFolder: 'R25_net8',
    tfm: 'net8.0-windows', runtimeLabel: '.NET 8.0', nugetVersion: '25.1.0', dwgFormat: 'DWG 2018',
    arch: 'x64 uniquement', ide: 'VS 2022 17.12+ / .NET 8 SDK', binaryBreak: false,
    defaultPath: 'C:\\Program Files\\Autodesk\\AutoCAD 2026\\acad.exe', badgeColor: '#8B5CF6',
    notes: 'Compatible binaire avec R25.0 (2025). Cible prioritaire KJL Studio.',
  },
  {
    year: 2027, series: 'R26.0', seriesNum: 26.0, family: 'R26', familyFolder: 'R26_net10',
    tfm: 'net10.0-windows', runtimeLabel: '.NET 10.0', nugetVersion: '26.0.0', dwgFormat: 'DWG 2018',
    arch: 'x64 uniquement', ide: 'VS 2026 (v18) / .NET 10 SDK', binaryBreak: true, breakLabel: 'Saut .NET 10',
    defaultPath: 'C:\\Program Files\\Autodesk\\AutoCAD 2027\\acad.exe', badgeColor: '#10B981',
    notes: 'Rupture binaire avec 2025/2026. Requiert .NET 10 SDK (net10.0-windows).',
  },
];

export const DEFAULT_APP_ID = 'kjl-airport-terminal-intel-bridge';
export const DEFAULT_BUNDLE_NAME = 'KjlAirportTerminalIntelBridge';
export const DEFAULT_COMMAND_GROUP = 'KJLAUTOSTUDIO';
export const DEFAULT_COMMAND_PREFIX = 'KJLASTUDIO_';
export const DEFAULT_AUTH_HEADER = 'X-KJL-Studio-Token';
export const DEFAULT_PRODUCT_CODE = '{712C113C-E7C5-43FA-BE6C-32366DAE0E1F}';
export const DEFAULT_UPGRADE_CODE = '{0C3EE577-8718-4E0E-9E7A-160CC15F9648}';
export const DEFAULT_BRIDGE_PORT = 5280;
export const BRIDGE_PORT_SPAN = 16;
export const BRIDGE_PROOF_CONTEXT = 'kjl-bridge-proof-v1';

export const BRIDGE_SCAN_PORTS: readonly number[] = Array.from(
  { length: BRIDGE_PORT_SPAN },
  (_, idx) => DEFAULT_BRIDGE_PORT + idx
);

export const DEFAULT_COMMANDS: readonly string[] = [
  'KJLASTUDIO_START',
  'KJLASTUDIO_STOP',
  'KJLASTUDIO_RESTART',
  'KJLASTUDIO_STATUS',
  'KJLASTUDIO_SELFTEST',
];
