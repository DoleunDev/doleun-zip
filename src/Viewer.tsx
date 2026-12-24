import { useEffect, useRef, useState } from 'react';
import type { Gateway } from './contract';
import { imageMimeType } from './images';

export interface ViewerImage {
  path: string;
  name: string;
}

interface ViewerProps {
  gateway: Gateway;
  archivePath: string;
  password: string | null;
  images: ViewerImage[];
  startIndex: number;
  onClose: () => void;
}

type FitMode = 'width' | 'height';

function shiftIndex(current: number, delta: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(Math.max(0, current + delta), total - 1);
}

export function Viewer({
  gateway,
  archivePath,
  password,
  images,
  startIndex,
  onClose,
}: ViewerProps) {
  const [index, setIndex] = useState(startIndex);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [fitMode, setFitMode] = useState<FitMode>('width');
  const [fullscreen, setFullscreen] = useState(false);
  const containerRef = useRef<HTMLElement | null>(null);
  const pendingRef = useRef<{ key: string; promise: Promise<Uint8Array> } | null>(null);

  const current = images[index];

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    setLoading(true);
    setLoadError(null);
    setImageUrl(null);
    if (!current) {
      setLoading(false);
      return;
    }
    const requestKey = `${archivePath}\u0000${current.path}\u0000${password ?? ''}`;
    let request: Promise<Uint8Array>;
    if (pendingRef.current?.key === requestKey) {
      request = pendingRef.current.promise;
    } else {
      request = gateway.readArchiveEntry(archivePath, current.path, password ?? undefined);
      pendingRef.current = { key: requestKey, promise: request };
    }
    request
      .then((bytes) => {
        if (cancelled) return;
        const data = new Uint8Array(bytes.byteLength);
        data.set(bytes);
        const blob = new Blob([data], { type: imageMimeType(current.name) });
        objectUrl = URL.createObjectURL(blob);
        setImageUrl(objectUrl);
        setLoading(false);
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        if (pendingRef.current?.promise === request) {
          pendingRef.current = null;
        }
        setLoadError(caught instanceof Error ? caught.message : '이미지를 읽지 못했습니다.');
        setLoading(false);
      });
    return () => {
      cancelled = true;
      if (objectUrl !== null) URL.revokeObjectURL(objectUrl);
    };
  }, [archivePath, current, gateway, password]);

  function goPrevious() {
    setIndex((value) => shiftIndex(value, -1, images.length));
  }

  function goNext() {
    setIndex((value) => shiftIndex(value, 1, images.length));
  }

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setIndex((value) => shiftIndex(value, -1, images.length));
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        setIndex((value) => shiftIndex(value, 1, images.length));
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [images.length]);

  useEffect(() => {
    function handleFullscreenChange() {
      setFullscreen(Boolean(document.fullscreenElement));
    }
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
        void document.exitFullscreen().catch(() => undefined);
      }
    };
  }, []);

  async function toggleFullscreen() {
    const next = !fullscreen;
    try {
      if (next) {
        const element = containerRef.current;
        if (element && typeof element.requestFullscreen === 'function') {
          await element.requestFullscreen();
          setFullscreen(true);
        } else {
          // 전체화면 API가 없는 환경에서도 뷰어는 화면 전체를 채운다.
          setFullscreen(true);
        }
      } else {
        if (document.fullscreenElement) await document.exitFullscreen();
        setFullscreen(false);
      }
    } catch {
      setFullscreen(document.fullscreenElement !== null);
    }
  }

  return (
    <section ref={containerRef} className="viewer" aria-label="내부 뷰어">
      <header className="viewer-bar">
        <button type="button" className="topbar-action" onClick={onClose}>
          목록으로
        </button>
        <div className="viewer-info">
          <span className="viewer-page" aria-label="페이지 위치">
            {index + 1} / {images.length}
          </span>
          <span className="viewer-name">{current?.name}</span>
        </div>
        <div className="viewer-actions">
          <button
            type="button"
            className="topbar-action"
            aria-pressed={fitMode === 'width'}
            onClick={() => setFitMode('width')}
          >
            폭 맞춤
          </button>
          <button
            type="button"
            className="topbar-action"
            aria-pressed={fitMode === 'height'}
            onClick={() => setFitMode('height')}
          >
            높이 맞춤
          </button>
          <button type="button" className="topbar-action" onClick={toggleFullscreen}>
            {fullscreen ? '전체화면 종료' : '전체화면'}
          </button>
        </div>
      </header>

      <div className="viewer-stage">
        <button
          type="button"
          className="viewer-nav viewer-prev"
          aria-label="이전 이미지"
          onClick={goPrevious}
          disabled={index === 0}
        >
          ‹
        </button>
        <div className="viewer-frame">
          {loading && <p className="viewer-status">불러오는 중…</p>}
          {!loading && loadError !== null && (
            <p className="viewer-status viewer-error" role="alert">
              {loadError}
            </p>
          )}
          {!loading && loadError === null && imageUrl !== null && current && (
            <img
              className="viewer-image"
              data-fit={fitMode}
              src={imageUrl}
              alt={current.name}
              onError={() => setLoadError('이미지를 표시하지 못했습니다.')}
            />
          )}
        </div>
        <button
          type="button"
          className="viewer-nav viewer-next"
          aria-label="다음 이미지"
          onClick={goNext}
          disabled={index === images.length - 1}
        >
          ›
        </button>
      </div>
    </section>
  );
}
