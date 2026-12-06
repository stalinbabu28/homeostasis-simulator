// Explicit bilateral handshake. Uses agents' local decisions, never true state.
export class AssistanceExchange {
  constructor(){this.pending=null;this.active=null;this.serial=0;this.nextRequest=0;}
  begin(time,requester,provider,bus){
    const events=[];
    if(this.active&&time>=this.active.until){
      const c=this.active;
      events.push({type:'assistance-completed',time,contract:{...c},deliveryFraction:c.delivered/(c.amount*(c.until-c.start)),observedDeliveryChange:(provider.observation.oxygenDelivery??1)-c.initialDelivery,reason:'Measured delivered assistance and provider-local oxygen delivery; change alone does not prove causality.'});
      this.active=null;
    }
    if(this.pending&&time>=this.pending.expires){events.push({type:'assistance-expired',time,requestId:this.pending.id,reason:'Handshake did not finish before its deadline.'});this.pending=null;}
    if(!this.pending&&!this.active&&time>=this.nextRequest&&requester.belief>.15){
      const request={id:`help${++this.serial}`,amount:.45*requester.belief,expires:time+30};
      this.pending={...request,stage:'requested'};this.nextRequest=time+15;
      events.push({type:'assistance-request',time,requestId:request.id,reason:`Respiratory urgency ${requester.belief.toFixed(2)} requires support.`},bus.send(requester.id,provider.id,request,time,'help-request'));
    }
    return events;
  }
  handle(deliveries,time,requester,provider,bus){
    const events=[];
    for(const event of deliveries){
      if(event.type!=='delivered')continue;
      const m=event.message,p=m.payload,r=this.pending;
      if(!r||p.id!==r.id||time>=r.expires)continue;
      if(m.kind==='help-request'&&r.stage==='requested'){
        const offer=provider.offerAssistance(p.amount);
        r.stage='offered';r.amount=offer.amount;
        events.push({type:offer.amount>0?'assistance-offer':'assistance-rejected',time,requestId:r.id,amount:offer.amount,reason:offer.reason},bus.send(provider.id,requester.id,{id:r.id,...offer},time,'help-offer'));
      }else if(m.kind==='help-offer'&&r.stage==='offered'){
        const accept=p.amount>0&&requester.acceptsAssistance();r.stage='answered';
        events.push(bus.send(requester.id,provider.id,{id:r.id,accept},time,'help-answer'));
        if(!accept)events.push({type:'assistance-rejected',time,requestId:r.id,reason:p.amount<=0?'Provider offered no capacity.':'Requester no longer needs assistance.'});
      }else if(m.kind==='help-answer'&&r.stage==='answered'){
        if(p.accept){
          this.active={id:r.id,amount:r.amount,start:time,until:time+20,delivered:0,initialDelivery:provider.observation.oxygenDelivery??1};
          events.push({type:'assistance-accepted',time,contract:{...this.active},reason:'Acceptance delivered to provider; support requested for the next 20 seconds.'});
        }
        this.pending=null;
      }
    }
    return events;
  }
  account(applied,localDemand,dt){if(this.active)this.active.delivered+=Math.min(this.active.amount,Math.max(0,applied-localDemand))*dt;}
  snapshot(){return structuredClone({pending:this.pending,active:this.active});}
}
