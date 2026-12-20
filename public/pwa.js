// Makes JoltDesk Web installable. Browsers allow this over HTTPS only (and on localhost).
if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});
// Chrome and Edge report when the app can be installed. hosted.mjs shows a button for it.
addEventListener('beforeinstallprompt',event=>{event.preventDefault();window.joltInstall=event;dispatchEvent(new Event('jolt-install'));});
addEventListener('appinstalled',()=>{window.joltInstall=null;dispatchEvent(new Event('jolt-install'));});
