import os,glob
snippet=r'''
<!-- LEGAL-MIGUEL-V1 -->
<div id="legal-miguel" style="font:13px system-ui;padding:14px;text-align:center;border-top:1px solid #ddd;color:#444">
<a href="#" onclick="return legalShow('privacidad')">Privacidad</a> ·
<a href="#" onclick="return legalShow('terminos')">Términos</a> ·
<a href="#" onclick="return legalShow('cookies')">Cookies</a> ·
<a href="#" onclick="return legalShow('baja')">Baja / Borrar mis datos</a>
<div style="margin-top:6px">Precios en MXN. El precio total a pagar, con IVA incluido cuando aplique, se muestra antes de confirmar la compra; sin cargos ocultos.</div></div>
<div id="legal-cookie" style="display:none;position:fixed;left:12px;right:12px;bottom:12px;z-index:9999;background:#111;color:#fff;padding:14px;border-radius:12px;font:14px system-ui">Usamos almacenamiento local/cookies esenciales para que la app funcione y recordar tus datos en tu dispositivo. No vendemos tus datos. <button onclick="legalCookie(1)">Aceptar</button> <button onclick="legalCookie(0)">Solo esenciales</button></div>
<script>
var LEGAL={privacidad:"AVISO DE PRIVACIDAD\nResponsable: Miguel Ángel González Gutiérrez, Zapopan, Jalisco, México. Contacto: miguelg75@hotmail.com / WhatsApp 33 3315 0748.\nDatos: los que tú capturas en la app (negocio, clientes, productos, ventas) se guardan principalmente en tu dispositivo; solo se comparten con proveedores necesarios para operar (hosting, pagos, mensajería) o por obligación legal. Finalidades: operar la app, soporte, cobro y seguridad. No vendemos datos personales.\nDerechos ARCO y revocación: escribe al correo anterior. Puedes borrar tus datos locales desde Baja / Borrar mis datos. Conservación: mientras uses el servicio y plazos legales/fiscales aplicables.",
terminos:"TÉRMINOS DE USO\nUso lícito y responsable; eres responsable de la información que capturas y de respaldarla. El servicio se ofrece tal cual, con mejoras continuas; puede haber interrupciones por mantenimiento o terceros. Precios en MXN: el total con IVA incluido cuando aplique se confirma antes de pagar; la suscripción se renueva según el plan contratado y puedes cancelarla antes de la renovación. Reembolsos conforme a la ley y a la garantía publicada en la oferta vigente. Ley aplicable: México; jurisdicción: Jalisco, salvo norma imperativa en contrario.",
cookies:"COOKIES Y ALMACENAMIENTO LOCAL\nUsamos cookies/almacenamiento local esenciales (sesión, preferencias, datos de tu negocio en tu dispositivo) y, solo con tu aceptación, de medición. Puedes rechazar las no esenciales y borrarlas desde tu navegador; algunas funciones podrían limitarse.",
baja:"BAJA / BORRAR MIS DATOS\nPara cancelar tu suscripción escribe a miguelg75@hotmail.com o WhatsApp 33 3315 0748 con el correo de tu cuenta; la baja evita renovaciones futuras y conservas acceso hasta fin del periodo pagado. Para borrar datos locales de este dispositivo pulsa el botón siguiente; es irreversible."};
function legalShow(k){var b=confirm(LEGAL[k]+(k=="baja"?"\n\n¿Borrar ahora los datos locales de esta app en este dispositivo?":""));if(k=="baja"&&b){try{localStorage.clear();sessionStorage.clear();}catch(e){} alert("Datos locales borrados. Para baja de suscripción/cuenta escríbenos a miguelg75@hotmail.com");}return false;}
function legalCookie(v){try{localStorage.setItem("legal_cookie_consent",v?"all":"essential");}catch(e){}document.getElementById("legal-cookie").style.display="none";}
try{if(!localStorage.getItem("legal_cookie_consent"))document.getElementById("legal-cookie").style.display="block";}catch(e){}
</script>
<!-- /LEGAL-MIGUEL-V1 -->
'''
roots=["apps-10","apps-10-en","apps-5","apps-grandes/total-pyme","agente-ventas-web-whatsapp"]
n=0
for r in roots:
 for f in glob.glob(os.path.expanduser(f"~/workspace/{r}/**/*.html"),recursive=True):
  if "node_modules" in f: continue
  s=open(f,errors="ignore").read()
  if "LEGAL-MIGUEL-V1" in s: continue
  s=s.replace("</body>",snippet+"</body>",1) if "</body>" in s else s+snippet
  open(f,"w").write(s); n+=1
print("inyectados",n)
