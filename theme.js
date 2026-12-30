// Runs before the page is drawn, so that a chosen light or dark theme never flashes.
try { const theme = localStorage.getItem('rimline-tr-theme'); if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme; } catch { /* Private mode keeps the system theme. */ }
