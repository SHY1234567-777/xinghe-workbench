# -*- coding: utf-8 -*-
"""基于老师实际安装的本地助手包，生成修复版抓取助手包。

做了什么（只动必要文件，其它一律保持老师验证过的原样）：
  1. lib/wechat.js          ← 用仓库修复版覆盖（解析器支持快照回退 + usablePython 等）
  2. lib/_parser-snapshot.js ← 新增，从 src/data 生成的解析规则快照
  3. 安装.bat / 诊断.bat     ← LF 转 CRLF（12-05 包回归成 LF，双击闪退；12-03 v2 修过一次）

用法：
  python tools/build-local-agent-package.py <老师手上的原始包.zip> <输出.zip>

改了解析规则（src/data/02/03/04/06）后：
  先 node tools/build-parser-snapshot.js，再跑本脚本。
"""
import os
import sys
import zipfile
import tempfile
import shutil

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)              # xinghe-workbench
PROJECT = os.path.dirname(REPO)           # 星禾教师工作台


def decode_name(n):
    """zip 中文文件名常被 CP437 误解码，尽量还原成 GBK 原文。"""
    try:
        return n.encode('cp437').decode('gbk')
    except Exception:
        return n


def to_crlf(path):
    b = open(path, 'rb').read()
    # 统一成 LF 再全部转 CRLF，避免混用
    b = b.replace(b'\r\n', b'\n').replace(b'\n', b'\r\n')
    open(path, 'wb').write(b)


def main():
    if len(sys.argv) != 3:
        print('用法: python build-local-agent-package.py <原始包.zip> <输出.zip>')
        sys.exit(1)
    src_zip, out_zip = sys.argv[1], sys.argv[2]

    fixed_wechat = os.path.join(REPO, 'lib', 'wechat.js')
    fixed_snap = os.path.join(REPO, 'lib', '_parser-snapshot.js')
    for f in (fixed_wechat, fixed_snap):
        if not os.path.exists(f):
            print('缺少修复文件：' + f)
            sys.exit(1)

    tmp = tempfile.mkdtemp(prefix='xinghe-agent-pkg-')
    try:
        with zipfile.ZipFile(src_zip) as z:
            names = z.namelist()
            # 找到包内顶层目录（如 星禾本地助手/）
            tops = set(n.split('/')[0] for n in names if n.endswith('/') or '/' in n)
            top = sorted(tops)[0] if tops else ''
            z.extractall(tmp)

        root = os.path.join(tmp, top) if top else tmp

        # 1) 替换 wechat.js
        wpath = os.path.join(root, 'lib', 'wechat.js')
        if not os.path.exists(wpath):
            print('原始包结构异常：找不到 lib/wechat.js')
            sys.exit(1)
        shutil.copyfile(fixed_wechat, wpath)

        # 2) 新增快照
        shutil.copyfile(fixed_snap, os.path.join(root, 'lib', '_parser-snapshot.js'))

        # 3) 修 bat 换行为 CRLF（文件名在磁盘上已是正确中文/英文）
        for n in ('安装.bat', '诊断.bat'):
            p = os.path.join(root, n)
            if os.path.exists(p):
                to_crlf(p)

        # 4) 重新打包（UTF-8 文件名标记，避免再乱码）
        with zipfile.ZipFile(out_zip, 'w', zipfile.ZIP_DEFLATED) as z:
            for dirpath, _, files in os.walk(tmp):
                for fn in files:
                    full = os.path.join(dirpath, fn)
                    arc = os.path.relpath(full, tmp).replace(os.sep, '/')
                    zi = zipfile.ZipInfo(arc)
                    zi.filename = arc
                    zi.flag_bits |= 0x800  # UTF-8 filename
                    zi.compress_type = zipfile.ZIP_DEFLATED
                    with open(full, 'rb') as fh:
                        z.writestr(zi, fh.read())

        # 5) 校验
        with zipfile.ZipFile(out_zip) as z:
            chk = z.namelist()
            w = z.read(top + '/lib/wechat.js').decode('utf8', errors='replace')
            snap = [n for n in chk if n.endswith('_parser-snapshot.js')]
            print('输出：' + out_zip)
            print('文件数：' + str(len(chk)))
            print('wechat.js 含快照逻辑：' + str('_parser-snapshot' in w))
            print('快照文件：' + str(snap))
            for n in ('安装.bat', '诊断.bat'):
                b = z.read(top + '/' + n)
                print(n + ' CRLF=' + str(b.count(b'\r\n')) + ' LF-only=' + str(b.count(b'\n') - b.count(b'\r\n')))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == '__main__':
    main()
