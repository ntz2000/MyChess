"""Back up the live SQLite database or restore with the web service stopped."""
import argparse
from contextlib import closing
from pathlib import Path
import sqlite3


def existing(path):
    return sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)


def verify(connection):
    if connection.execute("PRAGMA quick_check").fetchone()[0] != "ok":
        raise ValueError("SQLite 检查失败。")
    tables = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if not {"rooms", "games"} <= tables:
        raise ValueError("此文件不是静棋数据库。")


def transfer(source, target, overwrite=False):
    if source.resolve() == target.resolve():
        raise ValueError("源文件与目标文件必须不同。")
    with closing(existing(source)) as src:
        verify(src)
        target.parent.mkdir(parents=True, exist_ok=True)
        if not overwrite:
            target.touch(mode=0o600, exist_ok=False)
        with closing(sqlite3.connect(target, timeout=15)) as dst:
            src.backup(dst)
            verify(dst)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["backup", "restore"])
    parser.add_argument("database", type=Path)
    parser.add_argument("backup", type=Path)
    args = parser.parse_args()
    try:
        if args.action == "backup":
            transfer(args.database, args.backup)
        else:
            if args.database.exists():
                preserved = args.database.with_suffix(".before-restore.sqlite3")
                transfer(args.database, preserved)
            transfer(args.backup, args.database, overwrite=True)
    except (OSError, sqlite3.Error, ValueError) as error:
        parser.exit(1, f"{error}\n")
    print("SQLite " + ("备份完成。" if args.action == "backup" else "恢复完成。"))


if __name__ == "__main__":
    main()
