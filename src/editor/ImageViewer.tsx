import { createResource, createSignal, Show } from 'solid-js';
import { copyImageToClipboard } from '../lib/clipboard';
import { errorMessage, formatBytes } from '../lib/format';
import { extname } from '../lib/paths';
import { call } from '../lib/rpc';
import { showContextMenu } from '../workbench/contextmenu';
import { notify } from '../workbench/notifications';

const MIME: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    bmp: 'image/bmp',
    ico: 'image/x-icon',
    avif: 'image/avif',
    tif: 'image/tiff',
    tiff: 'image/tiff',
};

function imageMenu(event: MouseEvent & { currentTarget: HTMLImageElement }) {
    const image = event.currentTarget;
    showContextMenu(event, [
        {
            label: 'Copy Image',
            icon: 'copy',
            disabled: !image.naturalWidth,
            run: () => copyImageToClipboard(image).catch((err: unknown) => notify.error(`Cannot copy image: ${errorMessage(err)}`)),
        },
    ]);
}

export function ImageViewer(props: { path: string; visible: boolean }) {
    const [data] = createResource(
        () => props.path,
        async (path) => {
            const base64 = await call<string>('fs.readBinary', { path });
            return { url: `data:${MIME[extname(path)] ?? 'application/octet-stream'};base64,${base64}`, size: Math.floor((base64.length * 3) / 4) };
        },
    );
    let img!: HTMLImageElement;
    const [zoomWidth, setZoomWidth] = createSignal<number>();
    const [natural, setNatural] = createSignal<{ w: number; h: number }>();
    const toggleZoom = () => {
        if (!img?.naturalWidth) return;
        if (zoomWidth()) setZoomWidth(undefined);
        else setZoomWidth(img.clientWidth < img.naturalWidth ? img.naturalWidth : img.naturalWidth * 2);
    };
    return (
        <div class="image-viewer" style={{ display: props.visible ? 'flex' : 'none' }} onClick={toggleZoom}>
            <Show when={data()} fallback={<div class="empty-state">{data.error ? String(data.error) : 'Loading...'}</div>}>
                {(image) => (
                    <>
                        <img
                            ref={img}
                            src={image().url}
                            alt=""
                            classList={{ fit: !zoomWidth() }}
                            width={zoomWidth()}
                            onContextMenu={imageMenu}
                            onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
                        />
                        <div class="image-info">
                            {natural() ? `${natural()?.w}×${natural()?.h}` : ''} {formatBytes(image().size)}
                        </div>
                    </>
                )}
            </Show>
        </div>
    );
}
