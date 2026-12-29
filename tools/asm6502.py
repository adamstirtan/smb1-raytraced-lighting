#!/usr/bin/env python3
"""Tiny two-pass 6502 assembler for this project's original code.

Supports the subset of instructions and addressing modes used by
src/stage2.s and src/lighting.s, labels, .byte/.word, .define, and
#<label / #>label. It exists so building the patched ROM needs only
python3, no cc65 install. It is not a general purpose assembler.
"""

import re

# opcode table: mnemonic -> {mode: opcode}
# modes: imp, acc, imm, zp, zpx, zpy, abs, abx, aby, izx, izy, ind, rel
OPS = {
    "adc": {"imm": 0x69, "zp": 0x65, "zpx": 0x75, "abs": 0x6D, "abx": 0x7D, "aby": 0x79, "izx": 0x61, "izy": 0x71},
    "and": {"imm": 0x29, "zp": 0x25, "zpx": 0x35, "abs": 0x2D, "abx": 0x3D, "aby": 0x39, "izx": 0x21, "izy": 0x31},
    "asl": {"acc": 0x0A, "zp": 0x06, "zpx": 0x16, "abs": 0x0E, "abx": 0x1E},
    "bcc": {"rel": 0x90}, "bcs": {"rel": 0xB0}, "beq": {"rel": 0xF0},
    "bmi": {"rel": 0x30}, "bne": {"rel": 0xD0}, "bpl": {"rel": 0x10},
    "bvc": {"rel": 0x50}, "bvs": {"rel": 0x70},
    "bit": {"zp": 0x24, "abs": 0x2C},
    "clc": {"imp": 0x18}, "cld": {"imp": 0xD8}, "cli": {"imp": 0x58},
    "clv": {"imp": 0xB8}, "sec": {"imp": 0x38}, "sed": {"imp": 0xF8},
    "sei": {"imp": 0x78},
    "cmp": {"imm": 0xC9, "zp": 0xC5, "zpx": 0xD5, "abs": 0xCD, "abx": 0xDD, "aby": 0xD9, "izx": 0xC1, "izy": 0xD1},
    "cpx": {"imm": 0xE0, "zp": 0xE4, "abs": 0xEC},
    "cpy": {"imm": 0xC0, "zp": 0xC4, "abs": 0xCC},
    "dec": {"zp": 0xC6, "zpx": 0xD6, "abs": 0xCE, "abx": 0xDE},
    "dex": {"imp": 0xCA}, "dey": {"imp": 0x88},
    "eor": {"imm": 0x49, "zp": 0x45, "zpx": 0x55, "abs": 0x4D, "abx": 0x5D, "aby": 0x59, "izx": 0x41, "izy": 0x51},
    "inc": {"zp": 0xE6, "zpx": 0xF6, "abs": 0xEE, "abx": 0xFE},
    "inx": {"imp": 0xE8}, "iny": {"imp": 0xC8},
    "jmp": {"abs": 0x4C, "ind": 0x6C},
    "jsr": {"abs": 0x20},
    "lda": {"imm": 0xA9, "zp": 0xA5, "zpx": 0xB5, "abs": 0xAD, "abx": 0xBD, "aby": 0xB9, "izx": 0xA1, "izy": 0xB1},
    "ldx": {"imm": 0xA2, "zp": 0xA6, "zpy": 0xB6, "abs": 0xAE, "aby": 0xBE},
    "ldy": {"imm": 0xA0, "zp": 0xA4, "zpx": 0xB4, "abs": 0xAC, "abx": 0xBC},
    "lsr": {"acc": 0x4A, "zp": 0x46, "zpx": 0x56, "abs": 0x4E, "abx": 0x5E},
    "nop": {"imp": 0xEA},
    "ora": {"imm": 0x09, "zp": 0x05, "zpx": 0x15, "abs": 0x0D, "abx": 0x1D, "aby": 0x19, "izx": 0x01, "izy": 0x11},
    "pha": {"imp": 0x48}, "php": {"imp": 0x08},
    "pla": {"imp": 0x68}, "plp": {"imp": 0x28},
    "rol": {"acc": 0x2A, "zp": 0x26, "zpx": 0x36, "abs": 0x2E, "abx": 0x3E},
    "ror": {"acc": 0x6A, "zp": 0x66, "zpx": 0x76, "abs": 0x6E, "abx": 0x7E},
    "rti": {"imp": 0x40}, "rts": {"imp": 0x60},
    "sbc": {"imm": 0xE9, "zp": 0xE5, "zpx": 0xF5, "abs": 0xED, "abx": 0xFD, "aby": 0xF9, "izx": 0xE1, "izy": 0xF1},
    "sta": {"zp": 0x85, "zpx": 0x95, "abs": 0x8D, "abx": 0x9D, "aby": 0x99, "izx": 0x81, "izy": 0x91},
    "stx": {"zp": 0x86, "zpy": 0x96, "abs": 0x8E},
    "sty": {"zp": 0x84, "zpx": 0x94, "abs": 0x8C},
    "tax": {"imp": 0xAA}, "tay": {"imp": 0xA8}, "tsx": {"imp": 0xBA},
    "txa": {"imp": 0x8A}, "txs": {"imp": 0x9A}, "tya": {"imp": 0x98},
}
MODE_SIZE = {"imp": 1, "acc": 1, "imm": 2, "zp": 2, "zpx": 2, "zpy": 2,
             "abs": 3, "abx": 3, "aby": 3, "izx": 2, "izy": 2, "ind": 3,
             "rel": 2}


class AsmError(Exception):
    pass


def _parse_number(tok):
    tok = tok.strip()
    if tok.startswith("$"):
        return int(tok[1:], 16)
    if tok.startswith("%"):
        return int(tok[1:], 2)
    if tok.startswith("0x"):
        return int(tok, 16)
    return int(tok, 10)


class Assembler:
    def __init__(self, org, defines=None):
        self.org = org
        self.defines = dict(defines or {})
        self.labels = {}

    def eval_expr(self, expr, pc=0):
        """Evaluate a small expression: terms joined by + or -, with
        optional leading < or > byte selectors handled by caller."""
        expr = expr.strip()
        if not expr:
            raise AsmError("empty expression")
        total = 0
        sign = 1
        for part in re.split(r"([+-])", expr):
            part = part.strip()
            if part == "+":
                sign = 1
            elif part == "-":
                sign = -1
            elif part:
                if part in self.labels:
                    val = self.labels[part]
                elif part in self.defines:
                    val = self.defines[part]
                elif part == "*":
                    val = pc
                else:
                    try:
                        val = _parse_number(part)
                    except ValueError:
                        raise AsmError(f"unknown symbol {part!r}")
                total += sign * val
                sign = 1
        return total

    def _operand_mode(self, mnemonic, operand, pc):
        op = operand.strip()
        modes = OPS[mnemonic]
        if not op:
            if "acc" in modes:
                return "acc", None
            return "imp", None
        if op.lower() == "a":
            return "acc", None
        if op.startswith("#"):
            return "imm", op[1:]
        low = op.lower()
        if low.startswith("(") and low.endswith(",x)"):
            return "izx", op[1:-3]
        if low.startswith("(") and low.endswith("),y"):
            return "izy", op[1:-3]
        if low.startswith("(") and low.endswith(")"):
            return "ind", op[1:-1]
        if low.endswith(",x"):
            expr = op[:-2]
            return ("zpx" if self._is_zp(expr, modes, "zpx") else "abx"), expr
        if low.endswith(",y"):
            expr = op[:-2]
            return ("zpy" if self._is_zp(expr, modes, "zpy") else "aby"), expr
        if "rel" in modes:
            return "rel", op
        if self._is_zp(op, modes, "zp"):
            return "zp", op
        return "abs", op

    def _is_zp(self, expr, modes, zp_mode):
        if zp_mode not in modes:
            return False
        expr = expr.strip()
        # Labels are absolute unless defined as a small define.
        if expr in self.defines:
            return self.defines[expr] < 0x100
        if re.fullmatch(r"\$[0-9a-fA-F]{1,2}", expr):
            return True
        if re.fullmatch(r"[0-9]{1,3}", expr):
            return int(expr) < 0x100
        return False

    def assemble(self, source):
        lines = []
        for raw in source.splitlines():
            line = raw.split(";")[0].rstrip()
            if line.strip():
                lines.append(line)
        # pass 1: labels and sizes
        for _pass in range(2):
            pc = self.org
            out = bytearray()
            for line in lines:
                rest = line.strip()
                m = re.match(r"^([A-Za-z_][A-Za-z0-9_]*):(.*)$", rest)
                if m:
                    if _pass == 0:
                        self.labels[m.group(1)] = pc
                    rest = m.group(2).strip()
                    if not rest:
                        continue
                if rest.startswith(".define"):
                    parts = rest.split(None, 2)
                    self.defines[parts[1]] = self.eval_expr(parts[2], pc)
                    continue
                if rest.startswith(".org"):
                    pc = self.eval_expr(rest[4:], pc)
                    if _pass == 1:
                        # Pad the output so file offsets match the
                        # assembled addresses (lighting.s places its
                        # data tables after the state region this way).
                        target = pc - self.org
                        if target < len(out):
                            raise AsmError(
                                f".org ${pc:04X} moves backwards over "
                                f"{len(out)} emitted bytes")
                        out += bytes(target - len(out))
                    continue
                if rest.startswith(".byte"):
                    vals = [v.strip() for v in rest[5:].split(",") if v.strip()]
                    if _pass == 1:
                        for v in vals:
                            out.append(self._byte_value(v, pc) & 0xFF)
                    pc += len(vals)
                    continue
                if rest.startswith(".word"):
                    vals = [v.strip() for v in rest[5:].split(",") if v.strip()]
                    if _pass == 1:
                        for v in vals:
                            w = self.eval_expr(v, pc)
                            out += bytes([w & 0xFF, (w >> 8) & 0xFF])
                    pc += 2 * len(vals)
                    continue
                if rest.startswith(".res"):
                    n = self.eval_expr(rest[4:], pc)
                    if _pass == 1:
                        out += bytes(n)
                    pc += n
                    continue
                parts = rest.split(None, 1)
                mnemonic = parts[0].lower()
                operand = parts[1] if len(parts) > 1 else ""
                if mnemonic not in OPS:
                    raise AsmError(f"unknown mnemonic {mnemonic!r} in {line!r}")
                mode, expr = self._operand_mode(mnemonic, operand, pc)
                if mode not in OPS[mnemonic]:
                    raise AsmError(f"{mnemonic} has no {mode} mode: {line!r}")
                size = MODE_SIZE[mode]
                if _pass == 1:
                    out.append(OPS[mnemonic][mode])
                    if mode == "imm":
                        out.append(self._byte_value(expr, pc) & 0xFF)
                    elif mode in ("zp", "zpx", "zpy", "izx", "izy"):
                        out.append(self.eval_expr(expr, pc) & 0xFF)
                    elif mode in ("abs", "abx", "aby", "ind"):
                        w = self.eval_expr(expr, pc)
                        out += bytes([w & 0xFF, (w >> 8) & 0xFF])
                    elif mode == "rel":
                        target = self.eval_expr(expr, pc)
                        off = target - (pc + 2)
                        if not -128 <= off <= 127:
                            raise AsmError(f"branch out of range: {line!r} off={off}")
                        out.append(off & 0xFF)
                pc += size
        return bytes(out)

    def _byte_value(self, expr, pc):
        expr = expr.strip()
        if expr.startswith("<"):
            return self.eval_expr(expr[1:], pc) & 0xFF
        if expr.startswith(">"):
            return (self.eval_expr(expr[1:], pc) >> 8) & 0xFF
        return self.eval_expr(expr, pc)


def assemble(source, org, defines=None):
    asm = Assembler(org, defines)
    data = asm.assemble(source)
    return data, asm.labels
