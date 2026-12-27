// Runs before the page is drawn. A file and not a script in the page, because the content security policy allows only files.
(() => {
  const look = localStorage.getItem('tollgate.look');
  if (look === 'light' || look === 'dark') {
    document.documentElement.dataset.theme = look;
  }
})();
