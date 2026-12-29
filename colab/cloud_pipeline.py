#!/usr/bin/env python3
"""PocketAdvance cloud pipeline (Google Colab friendly, also runs locally).

Stages:
  1. Environment probe (CPU / GPU / RAM / disk / toolchain)
  2. Optional source archive import
  3. GPU/CPU color-grading LUT generation for 2D pixel-art shader grades
  4. Dependency install + automated test run
  5. Clean source archive build
  6. Checkpoint + summary export (optionally to Google Drive)

Only the Python standard library is required. If torch (CUDA) or numpy are available,
the LUT stage runs vectorised on the GPU/CPU; otherwise it falls back to pure Python.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import tarfile
import time
import zipfile
from pathlib import Path

LUT_SIZE = 33
LUT_PRESETS = ("warm_cinema", "lcd_glow", "vivid_arcade", "cool_night")


def log(msg: str) -> None:
    print(f"[pocketadvance] {msg}", flush=True)


def run(cmd, cwd=None, check=True, capture=True, env=None, timeout=1200):
    log("$ " + " ".join(str(c) for c in cmd))
    proc = subprocess.run(
        [str(c) for c in cmd],
        cwd=str(cwd) if cwd else None,
        capture_output=capture,
        text=True,
        check=False,
        env=env,
        timeout=timeout,
    )
    if capture:
        if proc.stdout:
            print(proc.stdout, end="" if proc.stdout.endswith("\n") else "\n", flush=True)
        if proc.stderr:
            print(proc.stderr, end="" if proc.stderr.endswith("\n") else "\n", flush=True)
    if check and proc.returncode != 0:
        raise RuntimeError(f"Command failed ({proc.returncode}): {' '.join(map(str, cmd))}")
    return proc


def parse_args():
    ap = argparse.ArgumentParser(description="PocketAdvance cloud pipeline")
    ap.add_argument("--repo", default="/content/pocketadvance", help="Repo root to test/archive")
    ap.add_argument("--out", default=None, help="Output dir (default: <repo>/colab/output)")
    ap.add_argument("--drive", default=None, help="Checkpoint dir (e.g. /content/drive/MyDrive/PocketAdvance)")
    ap.add_argument("--import-archive", default=None, help="Optional .tar.gz/.zip source archive to extract into --repo")
    ap.add_argument("--skip-tests", action="store_true", help="Skip npm test")
    ap.add_argument("--skip-luts", action="store_true", help="Skip LUT generation")
    ap.add_argument("--skip-archive", action="store_true", help="Skip source archive build")
    ap.add_argument("--keep-going", action="store_true", help="Continue on stage errors and record them")
    ap.add_argument("--device", default="auto", choices=["auto", "cuda", "cpu"])
    return ap.parse_args()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def detect_torch():
    info = {"available": False, "cuda": False, "device": None, "version": None, "gpu_name": None}
    try:
        import torch  # noqa: F401
        info["available"] = True
        info["version"] = getattr(torch, "__version__", None)
        if torch.cuda.is_available():
            info["cuda"] = True
            info["gpu_name"] = torch.cuda.get_device_name(0)
            props = torch.cuda.get_device_properties(0)
            info["vram_gb"] = round(props.total_memory / (1024 ** 3), 2)
    except Exception as exc:  # pragma: no cover - environment dependent
        info["note"] = f"{type(exc).__name__}: {exc}"
    return info


def detect_nvidia_smi():
    if not shutil.which("nvidia-smi"):
        return None
    try:
        proc = subprocess.run(
            ["nvidia-smi", "--query-gpu=name,memory.total,driver_version", "--format=csv,noheader"],
            capture_output=True, text=True, timeout=15, check=False,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            return [line.strip() for line in proc.stdout.strip().splitlines()]
    except Exception:
        pass
    return None


def env_probe(repo: Path) -> dict:
    meminfo = {}
    try:
        for line in Path("/proc/meminfo").read_text().splitlines():
            key, _, rest = line.partition(":")
            if key in ("MemTotal", "MemAvailable"):
                meminfo[key] = int(rest.strip().split()[0]) * 1024
    except Exception:
        pass
    disk = shutil.disk_usage(str(repo if repo.exists() else Path.cwd()))
    info = {
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "python": sys.version.split()[0],
        "platform": platform.platform(),
        "machine": platform.machine(),
        "cpu_count": os.cpu_count(),
        "mem_total_gb": round(meminfo.get("MemTotal", 0) / (1024 ** 3), 2) if meminfo else None,
        "mem_available_gb": round(meminfo.get("MemAvailable", 0) / (1024 ** 3), 2) if meminfo else None,
        "disk_free_gb": round(disk.free / (1024 ** 3), 2),
        "disk_total_gb": round(disk.total / (1024 ** 3), 2),
        "colab": bool(os.environ.get("COLAB_RELEASE_TAG") or Path("/content").exists() and "colab" in platform.platform().lower()),
        "tools": {name: shutil.which(name) for name in ("node", "npm", "git", "java", "gradle", "nvidia-smi", "python3")},
        "torch": detect_torch(),
        "nvidia_smi": detect_nvidia_smi(),
    }
    try:
        if shutil.which("node"):
            info["node_version"] = run(["node", "--version"], check=False).stdout.strip()
        if shutil.which("npm"):
            info["npm_version"] = run(["npm", "--version"], check=False).stdout.strip()
    except Exception:
        pass
    return info


def extract_source(archive: Path, repo: Path) -> None:
    repo.mkdir(parents=True, exist_ok=True)
    if archive.name.endswith((".tar.gz", ".tgz", ".tar")):
        with tarfile.open(archive, "r:*") as tf:
            _safe_extract_tar(tf, repo)
    elif archive.suffix == ".zip":
        with zipfile.ZipFile(archive) as zf:
            _safe_extract_zip(zf, repo)
    else:
        raise ValueError(f"Unsupported archive type: {archive}")
    log(f"Extracted {archive.name} -> {repo}")


def _safe_members_tar(tf: tarfile.TarFile, dest: Path):
    dest_res = dest.resolve()
    for member in tf.getmembers():
        target = (dest / member.name).resolve()
        if not str(target).startswith(str(dest_res)):
            raise RuntimeError(f"Unsafe path in archive: {member.name}")
        yield member


def _safe_extract_tar(tf: tarfile.TarFile, dest: Path):
    tf.extractall(dest, members=_safe_members_tar(tf, dest))


def _safe_extract_zip(zf: zipfile.ZipFile, dest: Path):
    dest_res = dest.resolve()
    for name in zf.namelist():
        target = (dest / name).resolve()
        if not str(target).startswith(str(dest_res)):
            raise RuntimeError(f"Unsafe path in archive: {name}")
    zf.extractall(dest)


# ---------- LUT generation ----------

def _grade_pixel(r: float, g: float, b: float, preset: str):
    # Work in display-referred 0..1 RGB, mimicking the runtime WebGL grade controls.
    def saturate(rr, gg, bb, amount):
        lum = 0.2126 * rr + 0.7152 * gg + 0.0722 * bb
        return (lum + (rr - lum) * amount, lum + (gg - lum) * amount, lum + (bb - lum) * amount)

    def contrast(rr, gg, bb, amount):
        return tuple(0.5 + (c - 0.5) * amount for c in (rr, gg, bb))

    if preset == "warm_cinema":
        r, g, b = contrast(r, g, b, 1.1)
        r, g, b = saturate(r, g, b, 1.12)
        r, g, b = r + 0.03, g + 0.012, b - 0.018
        r, g, b = (max(0.0, c) ** 1.03 for c in (r, g, b))
    elif preset == "lcd_glow":
        r, g, b = (max(0.0, c) ** 0.93 for c in (r, g, b))
        r, g, b = contrast(r, g, b, 1.07)
        r, g, b = saturate(r, g, b, 1.16)
        b += 0.012
    elif preset == "vivid_arcade":
        r, g, b = contrast(r, g, b, 1.12)
        r, g, b = saturate(r, g, b, 1.28)
        r, g, b = r + 0.006, g + 0.006, b + 0.01
    elif preset == "cool_night":
        r, g, b = saturate(r, g, b, 0.88)
        r, g, b = r * 0.9, g * 0.92, b * 0.98
        r, g, b = r - 0.012, g + 0.004, b + 0.04
        r, g, b = contrast(r, g, b, 1.04)
    else:
        raise ValueError(preset)
    clamp = lambda v: 0.0 if v < 0 else (1.0 if v > 1 else v)
    return clamp(r), clamp(g), clamp(b)


def _lut_torch(preset: str, device: str):
    import torch

    lin = torch.linspace(0.0, 1.0, LUT_SIZE, device=device, dtype=torch.float32)
    b, g, r = torch.meshgrid(lin, lin, lin, indexing="ij")
    rr, gg, bb = r.reshape(-1, 1), g.reshape(-1, 1), b.reshape(-1, 1)

    def sat(t, amount):
        lum = 0.2126 * t[:, 0:1] + 0.7152 * t[:, 1:2] + 0.0722 * t[:, 2:3]
        return lum + (t - lum) * amount

    def con(t, amount):
        return 0.5 + (t - 0.5) * amount

    t = torch.cat([rr, gg, bb], dim=1)
    if preset == "warm_cinema":
        t = con(t, 1.1)
        t = sat(t, 1.12)
        t = t + torch.tensor([0.03, 0.012, -0.018], device=device)
        t = torch.clamp(t, min=0.0) ** 1.03
    elif preset == "lcd_glow":
        t = torch.clamp(t, min=0.0) ** 0.93
        t = con(t, 1.07)
        t = sat(t, 1.16)
        t = t + torch.tensor([0.0, 0.0, 0.012], device=device)
    elif preset == "vivid_arcade":
        t = con(t, 1.12)
        t = sat(t, 1.28)
        t = t + torch.tensor([0.006, 0.006, 0.01], device=device)
    elif preset == "cool_night":
        t = sat(t, 0.88)
        t = t * torch.tensor([0.9, 0.92, 0.98], device=device)
        t = t + torch.tensor([-0.012, 0.004, 0.04], device=device)
        t = con(t, 1.04)
    else:
        raise ValueError(preset)
    t = torch.clamp(t, 0.0, 1.0)
    return t.detach().cpu().tolist()


def _lut_numpy(preset: str):
    import numpy as np

    lin = np.linspace(0.0, 1.0, LUT_SIZE, dtype=np.float32)
    b, g, r = np.meshgrid(lin, lin, lin, indexing="ij")
    rows = []
    for rr, gg, bb in zip(r.reshape(-1), g.reshape(-1), b.reshape(-1)):
        rows.append(_grade_pixel(float(rr), float(gg), float(bb), preset))
    return rows


def _lut_pure(preset: str):
    rows = []
    step = 1.0 / (LUT_SIZE - 1)
    for bi in range(LUT_SIZE):
        b = bi * step
        for gi in range(LUT_SIZE):
            g = gi * step
            for ri in range(LUT_SIZE):
                rows.append(_grade_pixel(ri * step, g, b, preset))
    return rows


def write_cube(path: Path, preset: str, rows) -> None:
    lines = [
        f"TITLE \"PocketAdvance {preset}\"",
        "# Generated by colab/cloud_pipeline.py",
        f"LUT_3D_SIZE {LUT_SIZE}",
        "DOMAIN_MIN 0.0 0.0 0.0",
        "DOMAIN_MAX 1.0 1.0 1.0",
    ]
    lines.extend(f"{r:.6f} {g:.6f} {b:.6f}" for r, g, b in rows)
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def _sha256_cube(rows) -> str:
    h = hashlib.sha256()
    for r, g, b in rows:
        h.update(f"{r:.6f} {g:.6f} {b:.6f}\n".encode())
    return h.hexdigest()


def generate_luts(out_dir: Path, device_pref: str) -> dict:
    luts_dir = out_dir / "luts"
    luts_dir.mkdir(parents=True, exist_ok=True)
    torch_info = detect_torch()
    use_torch = False
    use_numpy = False
    backend = "pure-python"
    device = "cpu"
    if torch_info["available"]:
        if device_pref == "cuda" and not torch_info["cuda"]:
            log("CUDA requested but unavailable; using CPU")
        elif device_pref in ("auto", "cuda") and torch_info["cuda"]:
            use_torch = True
            backend = "torch-cuda"
            device = "cuda"
            torch_info["device"] = "cuda"
        elif device_pref in ("auto", "cpu"):
            use_torch = True
            backend = "torch-cpu"
            device = "cpu"
            torch_info["device"] = "cpu"
    if not use_torch:
        try:
            import numpy  # noqa: F401
            use_numpy = True
            backend = "numpy-cpu"
        except Exception:
            use_numpy = False

    started = time.time()
    manifest = {
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "lut_size": LUT_SIZE,
        "backend": backend,
        "device": device,
        "torch": torch_info,
        "presets": [],
    }
    for preset in LUT_PRESETS:
        t0 = time.time()
        if use_torch:
            rows = _lut_torch(preset, device)
            if device == "cuda":
                try:
                    import torch
                    torch.cuda.synchronize()
                except Exception:
                    pass
        elif use_numpy:
            rows = _lut_numpy(preset)
        else:
            rows = _lut_pure(preset)
        target = luts_dir / f"{preset}.cube"
        write_cube(target, preset, rows)
        elapsed = time.time() - t0
        manifest["presets"].append({
            "name": preset,
            "file": f"luts/{preset}.cube",
            "entries": len(rows),
            "sha256": _sha256_cube(rows),
            "seconds": round(elapsed, 4),
        })
        log(f"LUT {preset}: {len(rows)} entries in {elapsed:.3f}s ({backend}/{device})")

    manifest["total_seconds"] = round(time.time() - started, 4)

    # Synthetic benchmark: 1080p-style frame grade throughput (GPU if available, else CPU timing).
    bench = {"backend": backend, "device": device, "frames_per_sec": None}
    try:
        if use_torch:
            import torch
            dev = torch.device(device)
            iters = 50 if device == "cuda" else 10
            frame = torch.rand((720, 1280, 3), device=dev)
            if device == "cuda":
                torch.cuda.synchronize()
            t0 = time.time()
            for _ in range(iters):
                lum = 0.2126 * frame[..., 0:1] + 0.7152 * frame[..., 1:2] + 0.0722 * frame[..., 2:3]
                out = lum + (frame - lum) * 1.15
                out = torch.clamp(0.5 + (out - 0.5) * 1.06, 0.0, 1.0)
            if device == "cuda":
                torch.cuda.synchronize()
            elapsed = time.time() - t0
            bench.update({"iters": iters, "resolution": "1280x720", "seconds": round(elapsed, 4), "frames_per_sec": round(iters / elapsed, 2)})
        elif use_numpy:
            import numpy as np
            frame = np.random.rand(720, 1280, 3).astype(np.float32)
            iters = 5
            t0 = time.time()
            for _ in range(iters):
                lum = 0.2126 * frame[..., 0:1] + 0.7152 * frame[..., 1:2] + 0.0722 * frame[..., 2:3]
                out = np.clip(0.5 + ((lum + (frame - lum) * 1.15) - 0.5) * 1.06, 0.0, 1.0)
            elapsed = time.time() - t0
            bench.update({"iters": iters, "resolution": "1280x720", "seconds": round(elapsed, 4), "frames_per_sec": round(iters / elapsed, 2)})
    except Exception as exc:  # pragma: no cover
        bench["error"] = f"{type(exc).__name__}: {exc}"
    manifest["benchmark"] = bench
    (out_dir / "luts_manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return manifest


# ---------- Tests / archive / checkpoint ----------

def run_tests(repo: Path, out_dir: Path) -> dict:
    result = {"ran": False, "passed": False, "returncode": None, "log": "test_results.txt"}
    log_path = out_dir / result["log"]
    npm = shutil.which("npm")
    node = shutil.which("node")
    if not npm or not node:
        msg = "node/npm not available in this environment; tests skipped"
        log(msg)
        log_path.write_text(msg + "\n", encoding="utf-8")
        result["skipped_reason"] = msg
        return result
    env = os.environ.copy()
    env.setdefault("CI", "1")
    deps_needed = not (repo / "node_modules" / "ws").exists()
    lines = []
    if deps_needed:
        proc = run([npm, "ci", "--omit=dev"], cwd=repo, check=False, env=env, timeout=900)
        lines.append(f"$ npm ci --omit=dev\n{proc.stdout}{proc.stderr}\n[exit {proc.returncode}]\n")
        if proc.returncode != 0:
            proc = run([npm, "install", "--omit=dev", "--no-audit", "--no-fund"], cwd=repo, check=False, env=env, timeout=900)
            lines.append(f"$ npm install --omit=dev\n{proc.stdout}{proc.stderr}\n[exit {proc.returncode}]\n")
    proc = run([npm, "test"], cwd=repo, check=False, env=env, timeout=900)
    lines.append(f"$ npm test\n{proc.stdout}{proc.stderr}\n[exit {proc.returncode}]\n")
    log_path.write_text("".join(lines), encoding="utf-8")
    result.update({"ran": True, "passed": proc.returncode == 0, "returncode": proc.returncode})
    return result


def build_archive(repo: Path, out_dir: Path) -> dict:
    script = repo / "scripts" / "build_archive.sh"
    if not script.exists():
        return {"built": False, "reason": "scripts/build_archive.sh missing"}
    archive_dir = out_dir / "archive"
    archive_dir.mkdir(parents=True, exist_ok=True)
    proc = run(["bash", script, archive_dir], cwd=repo, check=False, capture=True)
    path_line = (proc.stdout or "").strip().splitlines()[-1] if (proc.stdout or "").strip() else ""
    archive = Path(path_line)
    if proc.returncode != 0 or not archive.exists():
        return {"built": False, "returncode": proc.returncode, "stderr": proc.stderr}
    return {
        "built": True,
        "path": str(archive),
        "name": archive.name,
        "bytes": archive.stat().st_size,
        "sha256": sha256_file(archive),
    }


def write_checkpoint(drive: str | None, out_dir: Path, summary: dict) -> dict:
    if not drive:
        return {"enabled": False}
    target = Path(drive)
    try:
        target.mkdir(parents=True, exist_ok=True)
        copied = []
        for name in ("environment.json", "luts_manifest.json", "test_results.txt", "summary.json"):
            src = out_dir / name
            if src.exists():
                shutil.copy2(src, target / name)
                copied.append(name)
        luts_src = out_dir / "luts"
        if luts_src.exists():
            luts_dst = target / "luts"
            if luts_dst.exists():
                shutil.rmtree(luts_dst)
            shutil.copytree(luts_src, luts_dst)
            copied.append("luts/")
        arc = summary.get("archive", {})
        if arc.get("built") and Path(arc["path"]).exists():
            shutil.copy2(arc["path"], target / arc["name"])
            copied.append(arc["name"])
        return {"enabled": True, "target": str(target), "copied": copied}
    except Exception as exc:
        return {"enabled": True, "target": str(target), "error": f"{type(exc).__name__}: {exc}"}


def main() -> int:
    args = parse_args()
    repo = Path(args.repo).resolve()
    out_dir = Path(args.out).resolve() if args.out else repo / "colab" / "output"
    if args.import_archive:
        extract_source(Path(args.import_archive).resolve(), repo)
    if not repo.exists():
        print(f"Repo path does not exist: {repo}", file=sys.stderr)
        return 2
    out_dir.mkdir(parents=True, exist_ok=True)

    summary = {
        "pipeline": "pocketadvance-cloud-pipeline",
        "version": 1,
        "repo": str(repo),
        "out": str(out_dir),
        "started_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "stages": {},
        "errors": [],
    }

    def stage(name, fn):
        log(f"=== Stage: {name} ===")
        t0 = time.time()
        try:
            value = fn()
            summary["stages"][name] = {"ok": True, "seconds": round(time.time() - t0, 3), **({"result": value} if value is not None else {})}
            return value
        except Exception as exc:
            summary["errors"].append({"stage": name, "error": f"{type(exc).__name__}: {exc}"})
            summary["stages"][name] = {"ok": False, "seconds": round(time.time() - t0, 3), "error": f"{type(exc).__name__}: {exc}"}
            if not args.keep_going:
                raise
            return None

    try:
        env = stage("environment", lambda: env_probe(repo))
        (out_dir / "environment.json").write_text(json.dumps(env, indent=2) + "\n", encoding="utf-8")

        if not args.skip_luts:
            manifest = stage("luts", lambda: generate_luts(out_dir, args.device))
            if manifest:
                summary["luts"] = {"backend": manifest["backend"], "presets": [p["name"] for p in manifest["presets"]], "benchmark": manifest["benchmark"]}

        if not args.skip_tests:
            tests = stage("tests", lambda: run_tests(repo, out_dir))
            if tests:
                summary["tests"] = tests

        if not args.skip_archive:
            archive = stage("archive", lambda: build_archive(repo, out_dir))
            if archive:
                summary["archive"] = archive
    except Exception as exc:
        log(f"Pipeline aborted: {exc}")
        summary["aborted"] = str(exc)

    summary["finished_at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    summary["ok"] = not summary["errors"]
    (out_dir / "summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    summary["checkpoint"] = write_checkpoint(args.drive, out_dir, summary)
    (out_dir / "summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    log(f"Summary: {out_dir / 'summary.json'}")
    log(json.dumps(summary, indent=2))
    return 0 if summary["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
