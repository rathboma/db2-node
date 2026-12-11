// DDM parameter code points: the scalars and collections that appear inside
// commands and replies (Open Group C116 and C114). Cross-checked against
// Apache Derby's CodePoint.java and Wireshark's DRDA dissector unless noted.
export const Params = {
  /** Code point. */
  CODPNT: 0x000c,
  /** Data type definition name (QTDSQLX86, QTDSQL370, ...). */
  TYPDEFNAM: 0x002f,
  /** TYPDEF overrides (CCSIDs). */
  TYPDEFOVR: 0x0035,
  /** Code point data representation. */
  CODPNTDR: 0x0064,
  /** Resource type. */
  RSCTYP: 0x111f,
  /** Reason code. */
  RSNCOD: 0x1127,
  /** Resource name. */
  RSCNAM: 0x112d,
  /** Product-specific identifier, e.g. SQL11059. */
  PRDID: 0x112e,
  /** Conversational protocol error code. */
  PRCCNVCD: 0x113f,
  /** Version name. */
  VRSNAM: 0x1144,
  /** Server class name. */
  SRVCLSNM: 0x1147,
  /** Severity code. */
  SVRCOD: 0x1149,
  /** Syntax error code. */
  SYNERRCD: 0x114a,
  /** Server diagnostic information. */
  SRVDGN: 0x1153,
  /** Server product release level. */
  SRVRLSLV: 0x115a,
  /** Supervisor name. */
  SPVNAM: 0x115d,
  /** External name. */
  EXTNAM: 0x115e,
  /** Server name. */
  SRVNAM: 0x116d,
  /** Forget unit of work. */
  FORGET: 0x1186,
  /** Sync point operation type. */
  SYNCTYPE: 0x1187,
  /** Security manager name. */
  SECMGRNM: 0x1196,
  /** Manager dependency error code. */
  DEPERRCD: 0x119b,
  /** CCSID for single-byte characters. */
  CCSIDSBC: 0x119c,
  /** CCSID for double-byte characters. */
  CCSIDDBC: 0x119d,
  /** CCSID for mixed-byte characters. */
  CCSIDMBC: 0x119e,
  /** Release conversation. */
  RLSCONV: 0x119f,
  /** User id at the target system. */
  USRID: 0x11a0,
  /** Password. */
  PASSWORD: 0x11a1,
  /** Security mechanism. */
  SECMEC: 0x11a2,
  /** Security check code. */
  SECCHKCD: 0x11a4,
  /** Security service error number. */
  SVCERRNO: 0x11b4,
  /** Security token. */
  SECTKN: 0x11dc,
  /** New password. */
  NEWPASSWORD: 0x11de,
  /** Resynchronization type. */
  RSYNCTYP: 0x11ea,
  /** Manager-level list. */
  MGRLVLLS: 0x1404,
  /** Manager level number. */
  MGRLVLN: 0x1473,
  /** Global transaction id. */
  XID: 0x1801,
  /** Send packet. */
  SNDPKT: 0x1805,
  /** XA flags. */
  XAFLAGS: 0x1903,
  /** XA return value. */
  XARETVAL: 0x1904,
  /** Prepared/heuristic list. */
  PRPHRCLST: 0x1905,
  /** XID count. */
  XIDCNT: 0x1906,
  /** Timeout. */
  TIMEOUT: 0x1907,
  /** Response packet size. */
  RESPKTSZ: 0x1908,
  /** Encryption algorithm (AES security mechanisms). From IBM documentation, not the Derby or Wireshark tables. */
  ENCALG: 0x1909,
  /** Encryption key length (AES security mechanisms). From IBM documentation, not the Derby or Wireshark tables. */
  ENCKEYLEN: 0x190a,
  /** CCSID for XML data. */
  CCSIDXML: 0x1913,
  /** Packet object. */
  PKTOBJ: 0x1c04,
  /** Description error code. */
  DSCERRCD: 0x2101,
  /** Query protocol type. */
  QRYPRCTYP: 0x2102,
  /** RDB interrupt token. */
  RDBINTTKN: 0x2103,
  /** Product-specific data. */
  PRDDTA: 0x2104,
  /** RDB commit allowed. */
  RDBCMTOK: 0x2105,
  /** RDB collection identifier. */
  RDBCOLID: 0x2108,
  /** RDB package identifier. */
  PKGID: 0x2109,
  /** RDB package name. */
  PKGNAM: 0x210a,
  /** RDB package section number. */
  PKGSN: 0x210c,
  /** RDB package consistency token. */
  PKGCNSTKN: 0x210d,
  /** Return SET statement. */
  RTNSETSTT: 0x210e,
  /** RDB access manager class. */
  RDBACCCL: 0x210f,
  /** Relational database name. */
  RDBNAM: 0x2110,
  /** Output expected. */
  OUTEXP: 0x2111,
  /** RDB package name and consistency token. */
  PKGNAMCT: 0x2112,
  /** RDB package name, consistency token and section number. */
  PKGNAMCSN: 0x2113,
  /** Query block size. */
  QRYBLKSZ: 0x2114,
  /** Unit of work disposition. */
  UOWDSP: 0x2115,
  /** Return SQL descriptor area. */
  RTNSQLDA: 0x2116,
  /** FD:OCA descriptor offset. */
  FDODSCOFF: 0x2118,
  /** RDB allow updates. */
  RDBALWUPD: 0x211a,
  /** Hold cursor position. */
  SQLCSRHLD: 0x211f,
  /** Statement string delimiter. */
  STTSTRDEL: 0x2120,
  /** Statement decimal delimiter. */
  STTDECDEL: 0x2121,
  /** Package default character subtype. */
  PKGDFTCST: 0x2125,
  /** FD:OCA triplet parameter offset. */
  FDOTRPOFF: 0x212a,
  /** FD:OCA parameter offset. */
  FDOPRMOFF: 0x212b,
  /** Query block protocol control. */
  QRYBLKCTL: 0x2132,
  /** Query externalized data size. */
  QRYEXTDTASZ: 0x2134,
  /** Correlation token. */
  CRRTKN: 0x2135,
  /** Maximum size of small data. */
  SMLDTASZ: 0x2136,
  /** Maximum size of medium data. */
  MEDDTASZ: 0x2137,
  /** Procedure name. */
  PRCNAM: 0x2138,
  /** RDB result set reply message package name list. */
  PKGSNLST: 0x2139,
  /** Number of fetch or insert rows. */
  NBRROW: 0x213a,
  /** Target default value return. */
  TRGDFTRT: 0x213b,
  /** Query relative scrolling action. */
  QRYRELSCR: 0x213c,
  /** Query row number. */
  QRYROWNBR: 0x213d,
  /** Query refresh answer set table. */
  QRYRFRTBL: 0x213e,
  /** Maximum result set count. */
  MAXRSLCNT: 0x2140,
  /** Maximum number of extra blocks. */
  MAXBLKEXT: 0x2141,
  /** Result set flags. */
  RSLSETFLG: 0x2142,
  /** Type of SQL descriptor area. */
  TYPSQLDA: 0x2146,
  /** Output override option. */
  OUTOVROPT: 0x2147,
  /** Return of EXTDTA option. */
  RTNEXTDTA: 0x2148,
  /** Query attribute for scrollability. */
  QRYATTSCR: 0x2149,
  /** Query attribute for rowset. */
  QRYATTSET: 0x214a,
  /** Dynamic data format. */
  DYNDTAFMT: 0x214b,
  /** Free previously returned references. */
  FREPRVREF: 0x214c,
  /** GETNXTCHK option; IBM's JDBC driver sends X'03'. */
  GETNXTOPT: 0x214d,
  /** Most bytes GETNXTCHK may return. */
  GETNXTLEN: 0x214e,
  /** Progressive reference a GETNXTCHK reads. */
  GETNXTREF: 0x214f,
  /** Query attribute for updatability. */
  QRYATTUPD: 0x2150,
  /** Query scroll orientation. */
  QRYSCRORN: 0x2152,
  /** Query row sensitivity. */
  QRYROWSNS: 0x2153,
  /** Query block reset. */
  QRYBLKRST: 0x2154,
  /** Query returns data. */
  QRYRTNDTA: 0x2155,
  /** Query rowset size. */
  QRYROWSET: 0x2156,
  /** Query attribute for sensitivity. */
  QRYATTSNS: 0x2157,
  /** Query instance identifier. */
  QRYINSID: 0x215b,
  /** Query close implicit. */
  QRYCLSIMP: 0x215d,
  /** Query close lock release. */
  QRYCLSRLS: 0x215e,
  /** Query optimization value (Wireshark calls X'215F' QRYBLKFCT). */
  QRYOPTVAL: 0x215f,
  /** SQL diagnostics level. */
  DIAGLVL: 0x2160,
  /** GETNXTCHK: first request for this reference. */
  GETNXTFST: 0x2162,
  /** ENDDTARM: the value has no more data. */
  ENDDTA: 0x2164,
  /** Force fixed row query protocol. */
  FRCFIXROW: 0x2410,
  /** Limited block protocol. */
  LMTBLKPRC: 0x2417,
  /** Fixed row query protocol. */
  FIXROWPRC: 0x2418,
  /** Character subtype mixed byte. */
  CSTMBCS: 0x2435,
  /** Server list. */
  SRVLST: 0x244e,
} as const
