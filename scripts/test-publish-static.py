"""Offline regression for cached HTML, upload order and failure before cutover."""
import fnmatch
import os
from pathlib import Path
import subprocess
import sys
import tempfile

def fake_s3(args):
    command, src, uri, *flags = args
    assert command in ("cp", "sync") and uri.startswith("s3://test/")
    assert "--delete" not in flags
    target = Path("bucket") / uri.removeprefix("s3://test/")
    with open("order", "a") as log:
        print(src, file=log)
    if src == os.environ.get("STOP"):
        sys.exit(7)
    if command == "cp":
        assert "no-store" in flags[flags.index("--cache-control")+1]
        assert target.as_posix() == src.replace("dist/", "bucket/", 1)
        target.write_bytes(Path(src).read_bytes())
        return
    excludes = [flags[i+1] for i,x in enumerate(flags) if x=="--exclude"]
    for path in Path(src).rglob("*"):
        key = path.relative_to(src)
        if path.is_file() and not any(fnmatch.fnmatch(str(key),x) for x in excludes):
            dest = target / key
            assert dest.name != "index.html"
            dest.parent.mkdir(parents=True,exist_ok=True)
            dest.write_bytes(path.read_bytes())

def run(stop):
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        aws = root / "aws"
        aws.write_text("#!/usr/bin/env python3\n"+Path(__file__).read_text())
        aws.chmod(0o700)
        for prefix in ("", "vk/","preview/"):
            for name,version in (("dist","new"),("bucket","old")):
                base = root / name / prefix
                (base/"assets").mkdir(parents=True)
                (base/"index.html").write_text(version)
                (base/"assets"/(version+".js")).write_text(version)
        p = subprocess.run(["bash",str(Path(__file__).resolve().with_name("publish-static.sh"))],
            cwd=root,env=dict(PATH=folder+os.pathsep+os.environ["PATH"],BUCKET="test",ENDPOINT="offline",STOP=stop))
        assert p.returncode == (7 if stop else 0)
        bucket = root/"bucket"
        for prefix in ("", "vk/"):
            base = bucket/prefix
            assert (base/"assets/old.js").read_text()=="old"
            assert (base/"index.html").read_text()==("old" if stop else "new")
            if not stop:
                assert (base/"assets/new.js").read_text()=="new"
        assert not (bucket/"preview/assets/new.js").exists()
        assert (bucket/"preview/index.html").read_text()=="old"
        if not stop:
            assert (root/"order").read_text().splitlines()==["dist/assets","dist/vk/assets","dist","dist/vk/index.html","dist/index.html"]
        print("PASS",stop or "success")

if __name__=="__main__":
    if Path(sys.argv[0]).name=="aws":
        assert sys.argv[1]=="s3"
        fake_s3(sys.argv[2:])
    else:
        for failure in ("dist/assets","dist/vk/assets","dist",""):
            run(failure)
