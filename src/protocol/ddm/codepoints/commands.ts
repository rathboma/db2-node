// DDM command code points (Open Group C116). Cross-checked against Apache
// Derby's CodePoint.java and Wireshark's DRDA dissector.
export const Commands = {
  /** Exchange server attributes. */
  EXCSAT: 0x1041,
  /** Sync point control request. */
  SYNCCTL: 0x1055,
  /** Resynchronization. */
  SYNCRSY: 0x1069,
  /** Access security. */
  ACCSEC: 0x106d,
  /** Security check. */
  SECCHK: 0x106e,
  /** Sync point log. */
  SYNCLOG: 0x106f,
  /** Access RDB. */
  ACCRDB: 0x2001,
  /** Begin bind. */
  BGNBND: 0x2002,
  /**
   * Interrupt RDB request. From the DDM reference; not in the Derby or
   * Wireshark tables, so confirm against a server trace before relying on it.
   */
  INTRDBRQS: 0x2003,
  /** Bind SQL statement. */
  BNDSQLSTT: 0x2004,
  /** Close query. */
  CLSQRY: 0x2005,
  /** Continue query. */
  CNTQRY: 0x2006,
  /** Drop package. */
  DRPPKG: 0x2007,
  /** Describe SQL statement. */
  DSCSQLSTT: 0x2008,
  /** End bind. */
  ENDBND: 0x2009,
  /** Execute immediate SQL statement. */
  EXCSQLIMM: 0x200a,
  /** Execute SQL statement. */
  EXCSQLSTT: 0x200b,
  /** Open query. */
  OPNQRY: 0x200c,
  /** Prepare SQL statement. */
  PRPSQLSTT: 0x200d,
  /** RDB commit unit of work. */
  RDBCMM: 0x200e,
  /** RDB rollback unit of work. */
  RDBRLLBCK: 0x200f,
  /** Rebind package. */
  REBIND: 0x2010,
  /** Describe RDB table. */
  DSCRDBTBL: 0x2012,
  /** Set SQL environment. */
  EXCSQLSET: 0x2014,
  /** Get next chunk of a LOB by progressive reference. */
  GETNXTCHK: 0x2015,
} as const
