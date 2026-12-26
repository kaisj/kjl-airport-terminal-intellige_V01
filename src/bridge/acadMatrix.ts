/**
 * KJL AutoCAD Multi-Version Build & Compatibility Matrix (2015–2027 / R20–R26)
 * Adapted from KJL_CADWORKFOLOW2_-ULTIMATE-2027_V4_GM for Airport Terminal Intelligence.
 */

export interface AcadRelease {
  year: number;
  series: string;
  family: 'R20' | 'R21' | 'R22' | 'R23' | 'R24' | 'R25' | 'R26';
  tfm: 'net45' | 'net46' | 'net47' | 'net48' | 'net8.0-windows' | 'net10.0-windows';
  runtimeLabel: string;
  dwgFormat: string;
  arch: string;
  binaryBreak: boolean;
  defaultPath: string;
  badgeColor: string;
  notes: string;
}

export const ACAD_RELEASES: AcadRelease[] = [
  {
    year: 2015, series: 'R20.0', family: 'R20', tfm: 'net45', runtimeLabel: '.NET 4.5',
    dwgFormat: 'DWG 2013', arch: 'x64/x86', binaryBreak: true,
    defaultPath: 'C:\\Program Files\\Autodesk\\AutoCAD 2015\\acad.exe', badgeColor: '#F59E0B',
    notes: 'Base R20. Protégé par #if LEGACY_NET45.'
  },
  {
    year: 2018, series: 'R22.0', family: 'R22', tfm: 'net46', runtimeLabel: '.NET 4.6',
    dwgFormat: 'DWG 2018', arch: 'x64/x86', binaryBreak: true,
    defaultPath: 'C:\\Program Files\\Autodesk\\AutoCAD 2018\\acad.exe', badgeColor: '#F97316',
    notes: 'Format DWG 2018 introduit.'
  },
  {
    year: 2020, series: 'R23.1', family: 'R23', tfm: 'net47', runtimeLabel: '.NET 4.7',
    dwgFormat: 'DWG 2018', arch: 'x64', binaryBreak: false,
    defaultPath: 'C:\\Program Files\\Autodesk\\AutoCAD 2020\\acad.exe', badgeColor: '#0EA5E9',
    notes: 'Première édition exclusivement 64 bits.'
  },
  {
    year: 2021, series: 'R24.0', family: 'R24', tfm: 'net48', runtimeLabel: '.NET 4.8',
    dwgFormat: 'DWG 2018', arch: 'x64', binaryBreak: true,
    defaultPath: 'C:\\Program Files\\Autodesk\\AutoCAD 2021\\acad.exe', badgeColor: '#06B6D4',
    notes: 'Compatible binaire 2021–2024 sous .NET 4.8.'
  },
  {
    year: 2022, series: 'R24.1', family: 'R24', tfm: 'net48', runtimeLabel: '.NET 4.8',
    dwgFormat: 'DWG 2018', arch: 'x64', binaryBreak: false,
    defaultPath: 'C:\\Program Files\\Autodesk\\AutoCAD 2022\\acad.exe', badgeColor: '#06B6D4',
    notes: 'Partage le binaire R24_net48.'
  },
  {
    year: 2023, series: 'R24.2', family: 'R24', tfm: 'net48', runtimeLabel: '.NET 4.8',
    dwgFormat: 'DWG 2018', arch: 'x64', binaryBreak: false,
    defaultPath: 'C:\\Program Files\\Autodesk\\AutoCAD 2023\\acad.exe', badgeColor: '#06B6D4',
    notes: 'Partage le binaire R24_net48.'
  },
  {
    year: 2024, series: 'R24.3', family: 'R24', tfm: 'net48', runtimeLabel: '.NET 4.8',
    dwgFormat: 'DWG 2018', arch: 'x64', binaryBreak: false,
    defaultPath: 'C:\\Program Files\\Autodesk\\AutoCAD 2024\\acad.exe', badgeColor: '#06B6D4',
    notes: 'Dernière version .NET Framework 4.8.'
  },
  {
    year: 2025, series: 'R25.0', family: 'R25', tfm: 'net8.0-windows', runtimeLabel: '.NET 8',
    dwgFormat: 'DWG 2018', arch: 'x64', binaryBreak: true,
    defaultPath: 'C:\\Program Files\\Autodesk\\AutoCAD 2025\\acad.exe', badgeColor: '#38BDF8',
    notes: 'Migration majeure vers .NET 8 (CoreCLR).'
  },
  {
    year: 2026, series: 'R25.1', family: 'R25', tfm: 'net8.0-windows', runtimeLabel: '.NET 8',
    dwgFormat: 'DWG 2018', arch: 'x64', binaryBreak: false,
    defaultPath: 'C:\\Program Files\\Autodesk\\AutoCAD 2026\\acad.exe', badgeColor: '#38BDF8',
    notes: 'Compatible binaire avec R25.0 (AutoCAD 2025).'
  },
  {
    year: 2027, series: 'R26.0', family: 'R26', tfm: 'net10.0-windows', runtimeLabel: '.NET 10',
    dwgFormat: 'DWG 2027', arch: 'x64', binaryBreak: true,
    defaultPath: 'C:\\Program Files\\Autodesk\\AutoCAD 2027\\acad.exe', badgeColor: '#10B981',
    notes: 'Nouvelle famille R26 sous .NET 10.'
  },
];

export const BRIDGE_SCAN_PORTS: readonly number[] = [
  5080, 5081, 5082, 5083, 5084, 5085,
  5280, 5281, 5282, 5283, 5284, 5285,
];

export const BRIDGE_PORT_SPAN = 6;
