const startup = document.getElementById("startup");
const status = startup.querySelector("[role=status]");
const retry = startup.querySelector("a");
retry.href = location.href;
retry.addEventListener("click", (event) => {
  event.preventDefault();
  // Retry the failed module graph in a fresh document at the same address.
  location.reload();
});

const slow = setTimeout(() => {
  status.textContent = "Shiply is taking longer to load.";
}, 5000);

try {
  await import("./workspace.js?v=startup-recovery");
  startup.remove();
} catch (error) {
  status.textContent = "Shiply couldn’t start.";
  console.error(error);
} finally {
  clearTimeout(slow);
}
