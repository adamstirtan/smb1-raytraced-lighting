# Base ROM Inventory

Facts recorded from the base ROM file supplied by Adam, for patch
targeting. The ROM itself is not in this repository and must not be
committed. See the `.gitignore` at the repo root.

## File

- File name as supplied: `Super_Mario_Bros.__World.nes`
- Size: 40976 bytes
- SHA256: `0b3d9e1f01ed1668205bab34d6c82b0e281456e137352e4f36a9b2cfa3b66dea`
- MD5: `f94bb9bb55f325d9af8a0fff80b9376d`

The hashes are recorded so a patch can check it is being applied to
the intended base file. No claim is made here that this hash matches
a particular known revision, since that has not been verified against
a hash source.

## Header

NES 2.0 header, 16 bytes:

```
4e 45 53 1a 02 01 01 08 00 00 00 00 02 00 00 01
```

Decoded:

- PRG ROM: 32 KB (2 x 16 KB units)
- CHR ROM: 8 KB (1 x 8 KB unit)
- Mapper: 0 (NROM)
- Mirroring: vertical

## Vectors

- NMI: `$8082`
- RESET: `$8000`
- IRQ: `$FFF0`

## Free space

No free PRG runs of 32 bytes or more were found. The PRG is packed,
which is expected for this game. New lighting code will not fit in
place, so expect either a mapper change (MMC3 is acceptable, see the
README) or careful reclamation of existing space.

## Prior modifications

The supplied file is understood to carry changes from an earlier
Christmas hack. Those changes are not identifiable from the header
alone, and this inventory does not attempt to catalogue them. Anyone
building a patch against this base should diff against a known clean
copy first, and record what they find here.
