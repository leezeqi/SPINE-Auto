import { MonitorX } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';

const minimumWidth = 1280;

export function DesktopViewportGuard({ children, keepMounted = false }: { children: ReactNode; keepMounted?: boolean }) {
  const [supported, setSupported] = useState(() => window.innerWidth >= minimumWidth);
  useEffect(() => {
    const update = () => setSupported(window.innerWidth >= minimumWidth);
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  if (supported && !keepMounted) return children;
  return <>{keepMounted && <div style={{ display: supported ? 'contents' : 'none' }} inert={!supported}>{children}</div>}{!supported && <main className="desktop-blocker" data-desktop-viewport-state="blocked">
    <MonitorX size={42} />
    <h1>窗口太窄了</h1>
    <p>把浏览器窗口拉宽到 1280 像素以上就能继续使用。</p>
  </main>}</>;
}
