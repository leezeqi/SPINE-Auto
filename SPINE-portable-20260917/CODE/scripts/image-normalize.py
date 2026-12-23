import io
import re
import sys
import warnings
from PIL import Image, ImageOps

MAX_PIXELS = 16_777_216
MAX_METADATA_BYTES = 1_048_576
Image.MAX_IMAGE_PIXELS = MAX_PIXELS
warnings.simplefilter('ignore', Image.DecompressionBombWarning)

SENSITIVE_METADATA = re.compile(
    rb'(?:authorization\s*[:=]|bearer\s+[a-z0-9._-]{8,}|api[_ -]?key\s*[:=]|access[_ -]?token\s*[:=]|client[_ -]?secret\s*[:=]|sk-[a-z0-9_-]{12,})',
    re.IGNORECASE,
)

def metadata_bytes(opened):
    values = []
    for key, value in opened.info.items():
        encoded = value if isinstance(value, bytes) else str(value).encode('utf-8', 'replace')
        values.append(str(key).encode('utf-8', 'replace') + b'=' + encoded)
    try:
        for key, value in opened.getexif().items():
            encoded = value if isinstance(value, bytes) else str(value).encode('utf-8', 'replace')
            values.append(str(key).encode('utf-8', 'replace') + b'=' + encoded)
    except (AttributeError, TypeError, ValueError):
        pass
    payload = b'\x00'.join(values)
    if len(payload) > MAX_METADATA_BYTES:
        raise ValueError('IMAGE_METADATA_SIZE_INVALID')
    if SENSITIVE_METADATA.search(payload):
        raise ValueError('IMAGE_SENSITIVE_METADATA_REJECTED')
    return payload

def main():
    expected = sys.argv[1] if len(sys.argv) > 1 else ''
    purpose = sys.argv[2] if len(sys.argv) > 2 else 'rgba'
    formats = {'image/png': 'PNG', 'image/jpeg': 'JPEG', 'image/webp': 'WEBP'}
    if expected not in formats:
        raise ValueError('MEDIA_TYPE_UNSUPPORTED')
    source = sys.stdin.buffer.read(32 * 1024 * 1024 + 1)
    if not source or len(source) > 32 * 1024 * 1024:
        raise ValueError('IMAGE_SIZE_INVALID')
    with Image.open(io.BytesIO(source)) as opened:
        if opened.format != formats[expected]:
            raise ValueError('IMAGE_MEDIA_MISMATCH')
        metadata_bytes(opened)
        if opened.width < 1 or opened.height < 1 or opened.width * opened.height > MAX_PIXELS:
            raise ValueError('IMAGE_PIXEL_BUDGET_EXCEEDED')
        opened.load()
        transposed = ImageOps.exif_transpose(opened)
        if purpose == 'mask-alpha':
            alpha = transposed.convert('L')
            image = Image.new('RGBA', alpha.size, (255, 255, 255, 0))
            image.putalpha(alpha)
        elif purpose == 'rgba':
            image = transposed.convert('RGBA')
        else:
            raise ValueError('IMAGE_PURPOSE_UNSUPPORTED')
        if image.width < 1 or image.height < 1 or image.width > 8192 or image.height > 8192:
            raise ValueError('IMAGE_DIMENSIONS_INVALID')
        output = io.BytesIO()
        image.save(output, format='PNG', optimize=False, compress_level=9)
        sys.stdout.buffer.write(output.getvalue())

try:
    main()
except Exception as error:
    sys.stderr.write(str(error)[:160])
    sys.exit(2)
