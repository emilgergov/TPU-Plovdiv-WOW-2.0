import collections
import hashlib
import io
import json
from pathlib import Path
import stat
import sys
import zipfile

archive, folder = map(Path, sys.argv[1:])
records = []
ignored = []
allowed = {'.pdf', '.docx', '.doc', '.txt', '.md', '.csv', '.json', '.png', '.jpeg', '.jpg', '.webp', '.tif', '.tiff', '.xlsx', '.xls'}

def extract(blob, parents):
    with zipfile.ZipFile(io.BytesIO(blob)) as opened:
        for info in opened.infolist():
            if info.is_dir():
                continue
            assert not stat.S_ISLNK(info.external_attr >> 16), 'ZIP symlink'
            name = Path(info.filename).name
            if name in {'.DS_Store', 'Thumbs.db'} or '__MACOSX' in Path(info.filename).parts:
                ignored.append('/'.join([*parents, info.filename]))
                continue
            suffix = Path(name).suffix.lower()
            payload = opened.read(info)
            source = [*parents, info.filename]
            if suffix == '.zip':
                extract(payload, source)
                continue
            identifier = f'D{len(records)+1:03}'
            assert suffix in allowed, f'Unsupported dossier format: {suffix}'
            (folder / (identifier + suffix)).write_bytes(payload)
            records.append(dict(id=identifier, name='/'.join(source), suffix=suffix,
                                sha256=hashlib.sha256(payload).hexdigest()))

extract(archive.read_bytes(), ['p7.zip'])
assert records, 'Empty dossier'
(folder / 'inventory.json').write_text(json.dumps(dict(documents=records, ignored=ignored,
    archiveSha256=hashlib.sha256(archive.read_bytes()).hexdigest()), ensure_ascii=False))
print('::notice title=KT135 original inventory::'+json.dumps(collections.Counter(x['suffix'] for x in records)))
