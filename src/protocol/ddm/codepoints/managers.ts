// DDM manager code points, used in MGRLVLLS to negotiate manager levels in
// EXCSAT (Open Group C116).
export const Managers = {
  AGENT: 0x1403,
  SUPERVISOR: 0x143c,
  SECMGR: 0x1440,
  CMNAPPC: 0x1444,
  DICTIONARY: 0x1458,
  CMNTCPIP: 0x1474,
  CMNSYNCPT: 0x147c,
  SYNCPTMGR: 0x14c0,
  RSYNCMGR: 0x14c1,
  CCSIDMGR: 0x14cc,
  MONITOR: 0x1900,
  XAMGR: 0x1c01,
  UNICODEMGR: 0x1c08,
  SQLAM: 0x2407,
  RDB: 0x240f,
} as const
