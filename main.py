#!/usr/bin/env python3
"""
Sandbox entrypoint: copy PREDICTED.json from MAKEFUN_BOT_DIR to MAKEFUN_OUTPUT_DIR.
"""
import os
import sys
import shutil
import json

def main():
    bot_dir = os.environ.get("MAKEFUN_BOT_DIR", os.path.dirname(os.path.abspath(__file__)))
    output_dir = os.environ.get("MAKEFUN_OUTPUT_DIR", "/output")
    
    src = os.path.join(bot_dir, "PREDICTED.json")
    dst_dir = output_dir
    dst = os.path.join(dst_dir, "PREDICTED.json")
    
    try:
        os.makedirs(dst_dir, exist_ok=True)
    except OSError as e:
        print(f"Failed to create output directory {dst_dir}: {e}", file=sys.stderr)
        sys.exit(1)
    
    try:
        # Read source and write to destination for byte-identical copy
        with open(src, "rb") as fsrc:
            content = fsrc.read()
        with open(dst, "wb") as fdst:
            fdst.write(content)
    except OSError as e:
        print(f"Failed to copy PREDICTED.json: {e}", file=sys.stderr)
        sys.exit(1)
    
    sys.exit(0)

if __name__ == "__main__":
    main()
