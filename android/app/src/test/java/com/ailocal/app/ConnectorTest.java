package com.ailocal.app;

import org.junit.Test;
import org.json.*;
import java.util.*;
import java.io.*;
import java.net.ServerSocket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.*;
import static org.junit.Assert.*;

public class ConnectorTest {
  @Test public void endpoints() throws Exception {
    assertEquals("http://localhost:8080/v1", LlamaServer.base("http://localhost:8080/v1/chat/completions"));
    assertEquals("https://example.org/ai/v1", LlamaServer.base("https://example.org/ai/"));
    for(String url:new String[]{"http://example.com","https://user:pass@example.org","https://example.org?key=x","file:///tmp/x"})
      assertThrows(Exception.class,()->LlamaServer.base(url));
  }

  @Test public void streamWithoutSendingCredential() throws Exception {
    try(ServerSocket socket=new ServerSocket(0,1,java.net.InetAddress.getByName("127.0.0.1"))) {
      socket.setSoTimeout(8000);
      CompletableFuture<Void> fixture=CompletableFuture.runAsync(()->{
        try(java.net.Socket client=socket.accept()){
          client.setSoTimeout(5000);
          BufferedReader in=new BufferedReader(new InputStreamReader(client.getInputStream(),StandardCharsets.UTF_8));
          assertTrue(in.readLine().startsWith("POST /v1/chat/completions "));
          int length=0;
          for(String line;!(line=in.readLine()).isEmpty();){
            assertFalse(line.toLowerCase(Locale.ROOT).startsWith("authorization:"));
            if(line.toLowerCase(Locale.ROOT).startsWith("content-length:"))length=Integer.parseInt(line.split(":")[1].trim());
          }
          char[] body=new char[length];
          for(int off=0;off<length;){int read=in.read(body,off,length-off);if(read<0)break;off+=read;}
          assertFalse(new String(body).contains("PRIVATE_VALUE"));
          String text="HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n"
              +"data: {\"choices\":[{\"delta\":{\"content\":\"Hola\"}}]}\n\n"
              +"data: {\"choices\":[{\"delta\":{\"content\":\" mundo\"}}]}\n\ndata: [DONE]\n\n";
          client.getOutputStream().write(text.getBytes(StandardCharsets.UTF_8));
        }catch(Exception e){throw new RuntimeException(e);}
      });
      JSONObject p=new JSONObject().put("server",new JSONObject().put("url","http://127.0.0.1:"+socket.getLocalPort()).put("model","test"))
          .put("messages",new JSONArray()).put("token","PRIVATE_VALUE");
      StringBuilder answer=new StringBuilder();
      assertEquals("stop",new LlamaServer().chat(p,()->false,answer::append));
      fixture.get(10,TimeUnit.SECONDS);
      assertEquals("Hola mundo",answer.toString());
    }
  }

  @Test public void twoFilesOneCommitNoForce() throws Exception {
    List<String> writes=new ArrayList<>();
    GitDesk desk=new GitDesk((route,method,data)->{
      if(!method.equals("GET")) writes.add(route);
      if(route.endsWith("/ref/heads/dev"))return new JSONObject("{object:{sha:'parent1'}}");
      if(route.endsWith("/commits/parent1"))return new JSONObject("{tree:{sha:'base1'}}");
      if(route.endsWith("/trees/base1"))return new JSONObject("{tree:[{path:'old',mode:'100644',sha:'old1'}]}");
      if(route.endsWith("/git/trees")){
        assertEquals(2,data.getJSONArray("tree").length());
        assertTrue(data.getJSONArray("tree").getJSONObject(1).isNull("sha"));
        return new JSONObject("{sha:'tree2'}");
      }
      if(route.endsWith("/git/commits")){
        assertEquals("parent1",data.getJSONArray("parents").getString(0));
        return new JSONObject("{sha:'12345678'}");
      }
      assertEquals("PATCH",method);assertFalse(data.getBoolean("force"));
      return new JSONObject();
    });
    JSONObject p=new JSONObject("{op:'review',repo:'test/example',branch:'dev',message:'batch',files:[{path:'src/app.js',text:'x'},{path:'old',sha:'old1',remove:true}]}");
    JSONObject review=desk.execute(p);
    assertTrue(writes.isEmpty());
    p.put("op","push").put("parent","stale");
    assertThrows(IOException.class,()->desk.execute(p));
    assertTrue(writes.isEmpty());
    p.put("parent",review.getString("parent"));
    assertTrue(desk.execute(p).getString("url").endsWith("/12345678"));
    assertEquals(3,writes.size());
  }
}
