// 在首帧前应用浏览器偏好。存储被禁用时仍要跟随系统明暗。
export const themeInitScript = `(function(){
  var root=document.documentElement, mode, color;
  try {
    mode=localStorage.getItem('theme');
    color=localStorage.getItem('color-scheme');
  } catch(e) {}
  var dark=mode==='dark'||(mode!=='light'&&window.matchMedia('(prefers-color-scheme: dark)').matches);
  root.classList.toggle('dark',dark);
  root.style.colorScheme=dark?'dark':'light';
  if(color)root.setAttribute('data-user-color',color);
})()`
