export class MessageBus {
  constructor(delay=0,ttl=30){this.delay=delay;this.ttl=ttl;this.queue=[];this.inboxes=new Map();this.serial=0;}
  send(from,to,payload,time,kind='summary'){
    const m={id:`m${++this.serial}`,kind,from,to,payload:structuredClone(payload),sentAt:time,deliverAt:time+this.delay,expiresAt:time+this.ttl};
    this.queue.push(m);return {type:'sent',time,message:structuredClone(m)};
  }
  deliver(time){
    const events=[],pending=[];
    for(const m of this.queue){
      if(time>m.expiresAt) events.push({type:'expired',time,message:m});
      else if(time>=m.deliverAt){
        if(!this.inboxes.has(m.to)) this.inboxes.set(m.to,new Map());
        this.inboxes.get(m.to).set(`${m.from}:${m.kind}`,m);events.push({type:'delivered',time,age:time-m.sentAt,message:m});
      }else pending.push(m);
    }
    this.queue=pending;return structuredClone(events);
  }
  receive(id,time){return [...(this.inboxes.get(id)?.values()||[])].filter(m=>time<=m.expiresAt).map(m=>structuredClone(m));}
}
