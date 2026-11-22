// Al tocar la foto de un brincolin se abre grande, sin marco ni titulo, sobre fondo oscuro.
// Se cierra con la X, con Esc o haciendo clic fuera de la foto.
document.addEventListener('click', (e) => {
  const foto = e.target.closest('.brincolin-card__foto img')
  if (!foto || !foto.getAttribute('src')) return
  Swal.fire({
    imageUrl: foto.src,
    imageAlt: foto.alt,
    showConfirmButton: false,
    showCloseButton: true,
    background: 'transparent',
    backdrop: 'rgba(0, 0, 0, .85)',
    padding: 0,
    width: 'auto',
    customClass: { popup: 'visor-foto', image: 'visor-foto__img', closeButton: 'visor-foto__cerrar' }
  })
})