const form=document.querySelector('#login'),message=document.querySelector('#message'),submit=document.querySelector('#submit');
// The session cookie is not sent when another site opens this page, so check again from here.
fetch('/auth/session').then(r=>{if(r.ok)location.replace('/');}).catch(()=>{});
form.onsubmit=async event=>{
  event.preventDefault();submit.disabled=true;message.textContent='';
  try{
    const r=await fetch('/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:form.username.value,password:form.password.value})});
    if(r.ok){location.replace('/');return;}
    message.textContent=(await r.json().catch(()=>({}))).error||'Could not log in.';
    form.password.value='';form.password.focus();
  }catch{message.textContent='The server did not answer. Try again.';}
  submit.disabled=false;
};
