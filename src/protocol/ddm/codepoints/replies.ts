// DDM reply messages (`*RM`) and reply data objects (Open Group C116).
// Cross-checked against Apache Derby's CodePoint.java and Wireshark's DRDA
// dissector.
export const Replies = {
  // Reply data
  /** Server attributes reply data (EXCSAT). */
  EXCSATRD: 0x1443,
  /** Access security reply data (ACCSEC). */
  ACCSECRD: 0x14ac,
  /** Monitor reply data. */
  MONITORRD: 0x1c00,

  // Reply messages
  /** Manager-level conflict. */
  MGRLVLRM: 0x1210,
  /** Manager dependency error. */
  MGRDEPRM: 0x1218,
  /** Security check reply. */
  SECCHKRM: 0x1219,
  /** Not authorized to command. */
  CMDATHRM: 0x121c,
  /** Permanent agent error. */
  AGNPRMRM: 0x1232,
  /** Resource limits reached. */
  RSCLMTRM: 0x1233,
  /** Conversational protocol error. */
  PRCCNVRM: 0x1245,
  /** Command processing completed. */
  CMDCMPRM: 0x124b,
  /** Data stream syntax error. */
  SYNTAXRM: 0x124c,
  /** Command not supported. */
  CMDNSPRM: 0x1250,
  /** Parameter not supported. */
  PRMNSPRM: 0x1251,
  /** Parameter value not supported. */
  VALNSPRM: 0x1252,
  /** Object not supported. */
  OBJNSPRM: 0x1253,
  /** Command check. */
  CMDCHKRM: 0x1254,
  /** Target not supported. */
  TRGNSPRM: 0x125f,
  /** Access to RDB completed. */
  ACCRDBRM: 0x2201,
  /** Query not open. */
  QRYNOPRM: 0x2202,
  /** RDB not accessed. */
  RDBNACRM: 0x2204,
  /** Open query complete. */
  OPNQRYRM: 0x2205,
  /** RDB package binding not active. */
  PKGBNARM: 0x2206,
  /** RDB currently accessed. */
  RDBACCRM: 0x2207,
  /** Begin bind error. */
  BGNBNDRM: 0x2208,
  /** RDB package binding process active. */
  PKGBPARM: 0x2209,
  /** Invalid description. */
  DSCINVRM: 0x220a,
  /** End of query. */
  ENDQRYRM: 0x220b,
  /** End unit of work condition. */
  ENDUOWRM: 0x220c,
  /** Abnormal end of unit of work. */
  ABNUOWRM: 0x220d,
  /** Data descriptor mismatch. */
  DTAMCHRM: 0x220e,
  /** Query previously opened. */
  QRYPOPRM: 0x220f,
  /** RDB not found. */
  RDBNFNRM: 0x2211,
  /** Open query failure. */
  OPNQFLRM: 0x2212,
  /** SQL error condition. */
  SQLERRRM: 0x2213,
  /** End of data (the GETNXTCHK chunk is complete). */
  ENDDTARM: 0x2214,
  /** RDB update reply message. */
  RDBUPDRM: 0x2218,
  /** Result set reply message. */
  RSLSETRM: 0x2219,
  /** RDB access failed. */
  RDBAFLRM: 0x221a,
  /** Command violation. */
  CMDVLTRM: 0x221d,
  /** Commitment request. */
  CMMRQSRM: 0x2225,
  /** Not authorized to RDB. */
  RDBATHRM: 0x22cb,
} as const
