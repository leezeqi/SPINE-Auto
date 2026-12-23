/** Public pixel identity for the local image workflow. File hashes are separate. */
interface PixelIdentity {
  imageId: string;
  pixelHash: string;
  width: number;
  height: number;
}
/** Legacy image keys omit kind. A working version always retains the real root image ID. */
export type ImageSourceKey = PixelIdentity & { kind?: 'image' };
export type WorkingVersionSourceKey = PixelIdentity & { kind: 'working-version'; documentId: string; workingVersionId: string };
export type SourceKey = ImageSourceKey | WorkingVersionSourceKey;

export interface ImageSize { width: number; height: number }

export interface PreparedWorkingImage extends ImageSize {
  png: Blob;
  pixelHash: string;
  thumbnail: Blob;
  conversion: 'strict-png' | 'browser-decoded' | 'resized';
  normalization: {
    orientation: 'unchanged' | 'from-image';
    colorSpace: 'unchanged' | 'browser-default';
  };
}

interface PreparedOriginal {
  fileName: string;
  mime: string;
  originalBlob: Blob;
  fileHash: string;
  originalSize: ImageSize;
}

export type PreparedImageInput =
  | (PreparedOriginal & { kind: 'ready'; working: PreparedWorkingImage })
  | (PreparedOriginal & { kind: 'needs-copy' });

export const MAX_WORKING_PIXELS = 16_000_000;
