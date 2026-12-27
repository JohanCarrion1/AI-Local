package com.ailocal.app;

import java.io.IOException;
import java.net.URLEncoder;
import java.util.*;
import org.json.*;

/** Git data API. A batch is published only by advancing the reviewed branch without force. */
final class GitDesk {
  interface Api { Object call(String path,String method,JSONObject data) throws Exception; }
  private final Api api;
  GitDesk(Api api) { this.api=api; }

  private static String enc(String s) throws Exception {
    return URLEncoder.encode(s,"UTF-8").replace("+","%20");
  }

  private JSONObject get(String path) throws Exception {
    return (JSONObject)api.call(path,"GET",null);
  }

  private JSONObject post(String path,JSONObject body) throws Exception {
    return (JSONObject)api.call(path,"POST",body);
  }

  private static String checked(String s) throws IOException {
    if(s.trim().isEmpty() || s.startsWith("/") || s.contains("\\") || s.matches("(?s).*\\p{Cntrl}.*"))
      throw new IOException("Ruta no válida.");
    for(String part:s.split("/",-1))
      if(part.isEmpty() || part.equals(".") || part.equals("..") || part.equalsIgnoreCase(".git"))
        throw new IOException("Revisa la ruta "+s);
    return s;
  }

  private static String refPath(String branch) throws Exception {
    return enc(checked(branch)).replace("%2F","/");
  }

  JSONObject execute(JSONObject p) throws Exception {
    String op=p.getString("op");
    if(op.equals("create")) {
      String name=p.getString("name").trim();
      if(!name.matches("[A-Za-z0-9_.-]{1,100}")) throw new IOException("Nombre de repositorio no válido.");
      JSONObject repo=post("/user/repos",new JSONObject().put("name",name)
          .put("private",p.optBoolean("private",true)).put("auto_init",true));
      return new JSONObject().put("message","Creado "+repo.getString("full_name")).put("url",repo.getString("html_url"));
    }
    String repo=p.getString("repo");
    if(!repo.matches("[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+") || !checked(repo).equals(repo))
      throw new IOException("Selecciona un repositorio.");
    String base="/repos/"+repo, branch=checked(p.getString("branch"));
    String ref=refPath(branch), git=base+"/git";
    if(op.equals("dispatch")) {
      String workflow=p.getString("workflow");
      if(!workflow.matches("[a-zA-Z0-9_.-]+\\.ya?ml|[0-9]+")) throw new IOException("Usa el nombre del archivo YAML o el ID.");
      api.call(base+"/actions/workflows/"+enc(workflow)+"/dispatches","POST",
          new JSONObject().put("ref",branch).put("inputs",p.optJSONObject("inputs")));
      return new JSONObject().put("message","GitHub aceptó la solicitud. Consulta Actions para ver el resultado.");
    }
    if(op.equals("push") || op.equals("review")) {
      JSONObject head=get(git+"/ref/heads/"+ref);
      String parent=head.getJSONObject("object").getString("sha");
      if(op.equals("push") && !parent.equals(p.getString("parent")))
        throw new IOException("La rama cambió. Revisa de nuevo los archivos.");
      String tree=get(git+"/commits/"+parent).getJSONObject("tree").getString("sha");
      JSONArray files=p.getJSONArray("files"), edits=new JSONArray(), review=new JSONArray();
      if(files.length()==0) throw new IOException("Añade al menos un archivo.");
      Map<String,JSONObject> trees=new HashMap<>();
      Set<String> paths=new HashSet<>();
      for(int i=0;i<files.length();i++) {
        JSONObject file=files.getJSONObject(i);
        String path=checked(file.getString("path"));
        if(!paths.add(path)) throw new IOException("Ruta duplicada: "+path);
        String dir=tree;
        JSONObject old=null;
        String[] parts=path.split("/");
        for(int j=0;j<parts.length;j++) {
          if(!trees.containsKey(dir)) {
            JSONObject listing=get(git+"/trees/"+dir);
            if(listing.optBoolean("truncated")) throw new IOException("Directorio incompleto. Abre una carpeta más pequeña.");
            JSONObject index=new JSONObject();
            JSONArray entries=listing.getJSONArray("tree");
            for(int n=0;n<entries.length();n++) {
              JSONObject entry=entries.getJSONObject(n);
              index.put(entry.getString("path"),entry);
            }
            trees.put(dir,index);
          }
          old=trees.get(dir).optJSONObject(parts[j]);
          if(old==null) break;
          if(j<parts.length-1) {
            if(!"tree".equals(old.getString("type"))) throw new IOException("La ruta atraviesa un archivo: "+path);
            dir=old.getString("sha");
          }
        }
        String mode=old==null?"100644":old.getString("mode");
        if(!mode.equals("100644") && !mode.equals("100755")) throw new IOException("No se puede sustituir un directorio o enlace: "+path);
        String sha=old==null?"":old.getString("sha");
        if(file.has("sha") && !file.getString("sha").equals(sha))
          throw new IOException("Cambió "+path+". Vuelve a abrirlo antes de subir.");
        boolean remove=file.optBoolean("remove");
        if(remove && old==null) throw new IOException("No existe "+path);
        review.put((remove?"Eliminar":old==null?"Crear":"Actualizar")+" · "+path);
        JSONObject entry=new JSONObject().put("path",path).put("mode",mode).put("type","blob");
        if(remove) entry.put("sha",JSONObject.NULL);
        else entry.put("content",file.getString("text"));
        edits.put(entry);
      }
      if(op.equals("review")) return new JSONObject().put("parent",parent).put("review",review);
      String message=p.getString("message").trim();
      if(message.isEmpty()) throw new IOException("Falta el mensaje de commit.");
      JSONObject next=post(git+"/trees",new JSONObject().put("base_tree",tree).put("tree",edits));
      if(tree.equals(next.getString("sha"))) throw new IOException("No hay cambios para subir.");
      JSONObject commit=post(git+"/commits",new JSONObject().put("message",message)
          .put("tree",next.getString("sha")).put("parents",new JSONArray().put(parent)));
      String sha=commit.getString("sha");
      api.call(git+"/refs/heads/"+ref,"PATCH",new JSONObject().put("sha",sha).put("force",false));
      return new JSONObject().put("message","Commit "+sha.substring(0,7)+" en "+branch)
          .put("url","https://github.com/"+repo+"/commit/"+sha);
    }
    JSONArray list;
    switch(op) {
      case "runs": list=get(base+"/actions/runs?per_page=12&branch="+enc(branch)).getJSONArray("workflow_runs"); break;
      case "workflows": list=get(base+"/actions/workflows?per_page=50").getJSONArray("workflows"); break;
      case "commits": list=(JSONArray)api.call(base+"/commits?per_page=15&sha="+enc(branch),"GET",null); break;
      case "branches": list=(JSONArray)api.call(base+"/branches?per_page=100","GET",null); break;
      case "issues": case "pulls": list=(JSONArray)api.call(base+"/"+op+"?state=open&per_page=25","GET",null); break;
      default: throw new IOException("Acción no disponible.");
    }
    JSONArray rows=new JSONArray();
    for(int i=0;i<list.length();i++) {
      JSONObject item=list.getJSONObject(i);
      if(op.equals("issues") && item.has("pull_request")) continue;
      String title=item.optString("name");
      if(op.equals("commits")) title=item.getString("sha").substring(0,7)+" "+item.getJSONObject("commit").getString("message").split("\n")[0];
      else if(op.equals("runs")) title=item.optString("display_title")+" · "+(item.isNull("conclusion")?item.optString("status"):item.optString("conclusion"));
      else if(op.equals("workflows")) title=item.getString("path")+" · "+item.getString("state");
      else if(item.has("number")) title="#"+item.getInt("number")+" "+item.getString("title");
      rows.put(new JSONObject().put("title",title).put("url",item.optString("html_url")));
    }
    return new JSONObject().put("rows",rows);
  }
}
