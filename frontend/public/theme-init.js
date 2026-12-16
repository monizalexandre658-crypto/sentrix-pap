// Aplica o tema guardado antes de a página ser desenhada, para o tema claro não abrir primeiro a escuro.
(function () {
  try {
    if (localStorage.getItem("sentrix_theme") === "light") {
      document.documentElement.setAttribute("data-sx-theme", "light");
      var meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute("content", "#f3f4f8");
      // iPhone (app no ecrã principal): no claro, a barra de estado usa letras escuras.
      var bar = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
      if (bar) bar.setAttribute("content", "default");
    }
  } catch (e) {
    // Sem armazenamento: fica o tema escuro.
  }
})();
