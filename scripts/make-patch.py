#!/usr/bin/env python3
"""生成 BSDIFF40 差分包。

用法：python make-patch.py <old.apk> <new.apk> <out.bin>
"""
import sys

import bsdiff4


def main() -> int:
    if len(sys.argv) != 4:
        print(__doc__)
        return 1
    old, new, out = sys.argv[1:4]
    bsdiff4.file_diff(old, new, out)
    print(f'ok: {out}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
