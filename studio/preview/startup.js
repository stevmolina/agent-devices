// Keep recovery independent of the workspace module graph.
document.querySelector("#startup a")?.addEventListener("click", (event) => {
  event.preventDefault();
  location.reload();
});
