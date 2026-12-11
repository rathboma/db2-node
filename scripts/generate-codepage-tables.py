#!/usr/bin/env python3
"""Generate the single-byte code page tables in src/encoding/tables/.

Run from the repository root:  python3 scripts/generate-codepage-tables.py

Uses Python's standard codecs where they have the code page, and glibc's
iconv (the `iconv` command) for the national EBCDIC code pages Python lacks,
so no extra packages are needed. Notes:
  - CCSID 1047 is cp037 plus the six positions where IBM's CCSID 1047 table
    differs from CCSID 37 (brackets, caret, not sign, Y acute, diaeresis).
    NL (0x15) and LF (0x25) keep IBM's CCSID 1047 mapping (0x15 = U+0085,
    0x25 = U+000A); the swapped z/OS UNIX variant is not used.
  - Bytes a Windows code page leaves undefined (only ever in 0x80-0x9F) map to
    the C1 control with the same value, as IBM's tables and the WHATWG
    decoders do. Any other undefined byte is an error.
  - iconv tables (codec `iconv:IBMnnn`) follow glibc, the same reference the
    unit tests use for CCSID 37, 500 and 1047. Where Python also has the code
    page they agree except for three glyph choices (273 0xBC overline vs
    macron, 1026 0x9D ogonek vs cedilla and 0xBC em dash vs macron).
"""

import subprocess
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / 'src' / 'encoding' / 'tables'

CCSID_1047_FROM_37 = {
    0x5F: '^', 0xB0: '¬', 0xAD: '[', 0xBA: 'Ý', 0xBB: '¨', 0xBD: ']',
}

EBCDIC_SUB = 0x3F
ASCII_SUB = 0x1A

# (ccsid, python codec, name, substitution byte, overrides)
TABLES = [
    (37, 'cp037', 'EBCDIC US/Canada', EBCDIC_SUB, None),
    (500, 'cp500', 'EBCDIC International', EBCDIC_SUB, None),
    (1047, 'cp037', 'EBCDIC Latin-1 Open Systems', EBCDIC_SUB, CCSID_1047_FROM_37),
    # National EBCDIC code pages used by Db2 for z/OS and IBM i; 114x are the
    # euro variants (0x9F is the euro sign, or 0x5A in 1142/1143).
    (273, 'iconv:IBM273', 'EBCDIC Germany/Austria', EBCDIC_SUB, None),
    (277, 'iconv:IBM277', 'EBCDIC Denmark/Norway', EBCDIC_SUB, None),
    (278, 'iconv:IBM278', 'EBCDIC Finland/Sweden', EBCDIC_SUB, None),
    (280, 'iconv:IBM280', 'EBCDIC Italy', EBCDIC_SUB, None),
    (284, 'iconv:IBM284', 'EBCDIC Spain/Latin America', EBCDIC_SUB, None),
    (285, 'iconv:IBM285', 'EBCDIC United Kingdom', EBCDIC_SUB, None),
    (297, 'iconv:IBM297', 'EBCDIC France', EBCDIC_SUB, None),
    (871, 'iconv:IBM871', 'EBCDIC Iceland', EBCDIC_SUB, None),
    (1025, 'iconv:IBM1025', 'EBCDIC Cyrillic', EBCDIC_SUB, None),
    (1026, 'iconv:IBM1026', 'EBCDIC Turkey', EBCDIC_SUB, None),
    (1140, 'iconv:IBM1140', 'EBCDIC US/Canada with euro', EBCDIC_SUB, None),
    (1141, 'iconv:IBM1141', 'EBCDIC Germany/Austria with euro', EBCDIC_SUB, None),
    (1142, 'iconv:IBM1142', 'EBCDIC Denmark/Norway with euro', EBCDIC_SUB, None),
    (1143, 'iconv:IBM1143', 'EBCDIC Finland/Sweden with euro', EBCDIC_SUB, None),
    (1144, 'iconv:IBM1144', 'EBCDIC Italy with euro', EBCDIC_SUB, None),
    (1145, 'iconv:IBM1145', 'EBCDIC Spain/Latin America with euro', EBCDIC_SUB, None),
    (1146, 'iconv:IBM1146', 'EBCDIC United Kingdom with euro', EBCDIC_SUB, None),
    (1147, 'iconv:IBM1147', 'EBCDIC France with euro', EBCDIC_SUB, None),
    (1148, 'iconv:IBM1148', 'EBCDIC International with euro', EBCDIC_SUB, None),
    (1149, 'iconv:IBM1149', 'EBCDIC Iceland with euro', EBCDIC_SUB, None),
    (850, 'cp850', 'PC Latin-1', ASCII_SUB, None),
    (912, 'iso8859_2', 'ISO 8859-2 Latin-2', ASCII_SUB, None),
    (915, 'iso8859_5', 'ISO 8859-5 Cyrillic', ASCII_SUB, None),
    (923, 'iso8859_15', 'ISO 8859-15 Latin-9', ASCII_SUB, None),
    (1250, 'cp1250', 'Windows Latin-2', ASCII_SUB, None),
    (1251, 'cp1251', 'Windows Cyrillic', ASCII_SUB, None),
    (1252, 'cp1252', 'Windows Latin-1', ASCII_SUB, None),
]


def iconv_table(name):
    out = subprocess.run(['iconv', '-f', name, '-t', 'UTF-32BE'],
                         input=bytes(range(256)), capture_output=True, check=True).stdout
    assert len(out) == 1024, f'{name}: iconv did not map every byte'
    chars = [chr(int.from_bytes(out[i:i + 4], 'big')) for i in range(0, 1024, 4)]
    return chars


def table(codec, overrides):
    if codec.startswith('iconv:'):
        chars = iconv_table(codec[len('iconv:'):])
        assert len(set(chars)) == 256, f'{codec}: table must be a bijection'
        return chars
    chars = []
    for b in range(256):
        try:
            chars.append(bytes([b]).decode(codec))
        except UnicodeDecodeError:
            assert 0x80 <= b <= 0x9F, f'{codec}: undefined byte 0x{b:02X} outside 0x80-0x9F'
            chars.append(chr(b))
    for b, ch in (overrides or {}).items():
        chars[b] = ch
    assert len(set(chars)) == 256, f'{codec}: table must be a bijection'
    return chars


def literal(chars):
    rows = []
    for start in range(0, 256, 16):
        row = ''.join(esc(c) for c in chars[start:start + 16])
        rows.append(f"    '{row}' + // 0x{start:02X}")
    rows[-1] = rows[-1].replace(' + //', ' //')
    return '\n'.join(rows)


def esc(c):
    o = ord(c)
    if 0x20 <= o < 0x7F and c not in "'\\":
        return c
    return f'\\u{o:04x}'


HEADER = '// GENERATED by scripts/generate-codepage-tables.py. Do not edit by hand.\n'


def write_table(ccsid, codec, name, sub, overrides):
    body = f"""{HEADER}import type {{ CodePageTable }} from './table'

/** CCSID {ccsid} ({name}): Unicode character for each byte 0x00-0xFF. */
export const CCSID_{ccsid}: CodePageTable = {{
  ccsid: {ccsid},
  name: '{name}',
  substitute: 0x{sub:02x},
  table: (
{literal(table(codec, overrides))}
  ),
}}
"""
    (OUT / f'ccsid-{ccsid}.generated.ts').write_text(body)


def write_index():
    imports = '\n'.join(
        f"import {{ CCSID_{c} }} from './ccsid-{c}.generated'" for c, *_ in TABLES)
    names = ', '.join(f'CCSID_{c}' for c, *_ in TABLES)
    body = f"""{HEADER}{imports}
import type {{ CodePageTable }} from './table'

export const CODE_PAGE_TABLES: readonly CodePageTable[] = [{names}]
"""
    (OUT / 'index.generated.ts').write_text(body)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for entry in TABLES:
        write_table(*entry)
    write_index()


if __name__ == '__main__':
    main()
