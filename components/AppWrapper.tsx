'use client';

import React, { useState, useEffect } from 'react';
import PocBar from './PocBar';
import Taskbar from './Taskbar';
import DevBar from './DevBar';
import Footer from './Footer';
import MinimalDock from './MinimalDock';
import Dock from './Dock';
import { useBitcoinOS } from '@/lib/utils/useBitcoinOS';
import { usePathname } from 'next/navigation';

interface AppWrapperProps {
  children: React.ReactNode;
}

export default function AppWrapper({ children }: AppWrapperProps) {
  const [devSidebarCollapsed, setDevSidebarCollapsed] = useState(true); // Default collapsed like Bitcoin Writer
  const [pocBannerVisible, setPocBannerVisible] = useState(true);
  const [isMobile, setIsMobile] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [dockStyle, setDockStyle] = useState<'minimal' | 'large'>('minimal');
  const { isInOS, setTitle } = useBitcoinOS();
  const pathname = usePathname();

  useEffect(() => {
    setMounted(true);
    
    // Check if mobile
    const checkMobile = () => {
      setIsMobile(window.innerWidth <= 768);
    };
    
    checkMobile();
    window.addEventListener('resize', checkMobile);
    
    if (typeof window !== 'undefined') {
      const savedDevCollapsed = localStorage.getItem('devSidebarCollapsed');
      const savedPocVisible = localStorage.getItem('pocBannerVisible');
      const savedDockStyle = localStorage.getItem('dockStyle') as 'minimal' | 'large' | null;
      
      setDevSidebarCollapsed(savedDevCollapsed !== null ? savedDevCollapsed === 'true' : true);
      setPocBannerVisible(savedPocVisible !== null ? savedPocVisible === 'true' : true);
      setDockStyle(savedDockStyle || 'minimal');
    }
    
    // Set app title when running in Bitcoin OS
    if (isInOS) {
      setTitle('bMusicX');
    }

    // Listen for dock style changes
    const handleDockStyleChange = (event: CustomEvent<string>) => {
      setDockStyle(event.detail as 'minimal' | 'large');
    };

    window.addEventListener('dockStyleChanged', handleDockStyleChange as EventListener);

    return () => {
      window.removeEventListener('resize', checkMobile);
      window.removeEventListener('dockStyleChanged', handleDockStyleChange as EventListener);
    };
  }, [isInOS, setTitle]);

  const handleDevSidebarCollapsedChange = (collapsed: boolean) => {
    setDevSidebarCollapsed(collapsed);
  };

  const handlePocBannerVisibilityChange = (visible: boolean) => {
    setPocBannerVisible(visible);
  };

  // The front page (the exchange) is its own full-bleed, phone-first layout.
  if (pathname === '/' || pathname?.startsWith('/album/') || pathname?.startsWith('/artist/') || pathname?.startsWith('/listen') || pathname?.startsWith('/records')) return <>{children}</>;

  if (!mounted) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', minHeight: '100vh' }}>
        {!isInOS && <PocBar />}
        {!isInOS && <Taskbar />}
        {!isMobile && !isInOS && <DevBar />}
        <div style={{ 
          paddingTop: isInOS ? '0' : '72px', // 40px POC banner + 32px taskbar
          paddingLeft: !isMobile && !isInOS && !devSidebarCollapsed ? '260px' : (!isMobile && !isInOS ? '60px' : '0'),
          flex: 1,
          background: 'linear-gradient(180deg, #1a1a1a 0%, #0a0a0a 100%)',
          transition: 'padding-left 0.3s ease'
        }}>
          {children}
        </div>
        <Footer />
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: '100vh' }}>
      {/* Only show PoC banner when NOT in Bitcoin OS */}
      {!isInOS && (
        <PocBar 
          isVisible={pocBannerVisible}
          onVisibilityChange={handlePocBannerVisibilityChange}
        />
      )}
      
      {/* Dev Sidebar - Desktop Only */}
      {!isMobile && !isInOS && (
        <DevBar onCollapsedChange={handleDevSidebarCollapsedChange} />
      )}
      
      {/* Clean taskbar - Only when NOT in Bitcoin OS */}
      {!isInOS && <Taskbar />}
      
      <div 
        className={`app-container ${isInOS ? '' : (!isMobile && devSidebarCollapsed ? 'with-dev-sidebar-collapsed' : '')}`}
        style={{ 
          paddingTop: isInOS ? '0' : (pocBannerVisible ? '72px' : '32px'), // Adjust based on PoC banner visibility
          paddingLeft: !isMobile && !isInOS && !devSidebarCollapsed ? '260px' : (!isMobile && !isInOS ? '60px' : '0'),
          flex: 1,
          background: 'linear-gradient(180deg, #1a1a1a 0%, #0a0a0a 100%)',
          transition: 'padding-left 0.3s ease'
        }}
      >
        {children}
      </div>
      
      <Footer />
      
      {/* Dock - Only show when not running in Bitcoin OS */}
      {!isInOS && (dockStyle === 'minimal' ? <MinimalDock /> : <Dock />)}
    </div>
  );
}