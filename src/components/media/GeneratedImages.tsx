import type { GeneratedImage } from '../chatFeed';
import { generatedImagePaths, imageSrc } from '../../lib/localImage';
import { toolArgString } from '../../lib/tools';
import { GeneratedImageCard, GeneratingGrid } from './GeneratedImageCard';
import { ImageStrip, type StripPicture } from './ImageStrip';

/**
 * What the agent generated: one image as a full card, several made one after
 * another as one row that scrolls sideways. Images still being made hold their
 * place in it.
 */
export function GeneratedImages({
  images,
  live,
}: {
  images: readonly GeneratedImage[];
  live: boolean;
}) {
  if (images.length === 1) {
    const { event, result } = images[0];
    return <GeneratedImageCard event={event} result={result} running={live && !result} />;
  }
  return (
    <ImageStrip
      size="lg"
      className="my-1.5"
      images={images.map((image) => stripPicture(image, live))}
    />
  );
}

function stripPicture({ event, result }: GeneratedImage, live: boolean): StripPicture {
  const alt = toolArgString(event.toolArgs, 'prompt') ?? 'Generated image';
  const reference = generatedImagePaths(result).find((path) => imageSrc(path) !== null);
  if (reference) return { reference, alt };
  const reply = result?.text?.trim() ?? '';
  return {
    reference: event.id,
    alt,
    placeholder:
      live && !result ? (
        <span role="status" aria-label={`Generating ${alt}`} className="block size-full">
          <GeneratingGrid />
        </span>
      ) : (
        <span className="flex size-full items-center justify-center p-3 text-center text-caption text-pretty text-muted">
          <span className="line-clamp-6">{reply === '' ? 'No image was generated.' : reply}</span>
        </span>
      ),
  };
}
