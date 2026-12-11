"""Exact Python AST scanner for OpenTology-Plus (symbols with line numbers, file-qualified calls, imports, routes/env/headers)."""
from __future__ import annotations
import ast
import json
import re
import sys
from pathlib import Path

NOISE_CALLS = {
    "len", "str", "int", "float", "bool", "list", "dict", "set", "tuple",
    "print", "range", "enumerate", "zip", "map", "filter", "sorted", "sum",
    "min", "max", "abs", "round", "any", "all", "isinstance", "issubclass",
    "hasattr", "getattr", "setattr", "type", "super", "open", "format",
    "append", "extend", "items", "keys", "values", "get", "pop", "strip",
    "split", "join", "replace", "lower", "upper", "startswith", "endswith",
    "encode", "decode", "dumps", "loads", "info", "debug", "warning", "error",
}

ENV_RE = re.compile(r"""os\.(?:getenv|environ\.get)\(\s*['"]([A-Z][A-Z0-9_]{2,})['"]|os\.environ\[\s*['"]([A-Z][A-Z0-9_]{2,})['"]\s*\]""")
HEADER_RE = re.compile(r"""['"](X-[A-Za-z0-9-]+|x-[a-z0-9-]+|Content-Type|Authorization)['"]""")
ROUTE_RE = re.compile(r"""@\w+\.(?:route|get|post|put|delete|patch)\(\s*['"]([^'"]+)['"]""")
SCRIPT_REF_RE = re.compile(r"""['"]([A-Za-z0-9_./-]+\.py)['"]""")


def dotted_name(node) -> str | None:
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        base = dotted_name(node.value)
        return f"{base}.{node.attr}" if base else node.attr
    return None


def scan_file(root: Path, file_path: Path) -> dict:
    rel = file_path.relative_to(root).as_posix()
    text = file_path.read_text(encoding="utf-8", errors="replace")
    lines = text.splitlines()
    symbols = []
    calls = []
    raw_imports = []
    anchors = []
    script_refs = []

    # Regex anchors & subprocess/script references with exact line numbers
    for idx, line in enumerate(lines, 1):
        for m in ROUTE_RE.finditer(line):
            anchors.append({"kind": "route", "value": m.group(1), "line": idx})
        for m in ENV_RE.finditer(line):
            val = m.group(1) or m.group(2)
            if val:
                anchors.append({"kind": "env", "value": val, "line": idx})
        for m in HEADER_RE.finditer(line):
            val = m.group(1)
            if val.lower() not in {"content-type", "authorization"}:
                anchors.append({"kind": "header", "value": val, "line": idx})
        if not line.lstrip().startswith("#"):
            for m in SCRIPT_REF_RE.finditer(line):
                script_refs.append(m.group(1))

    try:
        tree = ast.parse(text, filename=rel)
    except SyntaxError:
        return {"path": rel, "lang": "python", "loc": len(lines), "symbols": symbols, "calls": calls, "raw_imports": raw_imports, "anchors": anchors}

    for node in tree.body:
        if isinstance(node, ast.Import):
            for alias in node.names:
                raw_imports.append({"module": alias.name, "level": 0, "names": []})
        elif isinstance(node, ast.ImportFrom):
            raw_imports.append({
                "module": node.module or "",
                "level": node.level or 0,
                "names": [a.name for a in node.names if a.name != "*"],
            })

    def collect_calls(fn_node, caller_name: str):
        seen = set()
        for child in ast.walk(fn_node):
            if isinstance(child, ast.Call):
                callee = dotted_name(child.func)
                if not callee:
                    continue
                tail = callee.split(".")[-1]
                if callee in NOISE_CALLS or tail in NOISE_CALLS:
                    continue
                if callee not in seen:
                    seen.add(callee)
                    calls.append({"caller": caller_name, "callee": callee, "line": getattr(child, "lineno", fn_node.lineno)})

    for node in tree.body:
        if isinstance(node, ast.ClassDef):
            symbols.append({"name": node.name, "kind": "Class", "line": node.lineno})
            for item in node.body:
                if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    qname = f"{node.name}.{item.name}"
                    symbols.append({"name": qname, "kind": "Method", "line": item.lineno})
                    collect_calls(item, qname)
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            symbols.append({"name": node.name, "kind": "Function", "line": node.lineno})
            collect_calls(node, node.name)

    return {
        "path": rel,
        "lang": "python",
        "loc": len(lines),
        "symbols": symbols,
        "calls": calls[:60],
        "raw_imports": raw_imports,
        "script_refs": list(dict.fromkeys(script_refs))[:40],
        "anchors": anchors[:40],
    }


def main():
    root = Path(sys.argv[1]).resolve()
    files = json.loads(sys.stdin.read())
    out = [scan_file(root, root / f) for f in files]
    print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()
