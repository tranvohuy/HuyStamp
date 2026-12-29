// Browser only. No network, persistence or server calls in this module.
import * as asn from 'asn1js';
import {
  Certificate, AttributeTypeAndValue, Extension, BasicConstraints,
  ContentInfo, SignedData, EncapsulatedContentInfo, SignerInfo, IssuerAndSerialNumber,
  SignedAndUnsignedAttributes, Attribute, id_ContentType_Data, id_ContentType_SignedData
} from 'pkijs';

const utf8 = new TextEncoder();
const algorithm = {name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'};
const random = n => crypto.getRandomValues(new Uint8Array(n));
const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const unb64 = str => Uint8Array.from(atob(str),c=>c.charCodeAt(0));
const hex = bytes => Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('').toUpperCase();
const digest = bytes => crypto.subtle.digest('SHA-256',bytes);

async function wrappingKey(password,salt) {
  const bytes = utf8.encode(password);
  try {
    const base = await crypto.subtle.importKey('raw',bytes,'PBKDF2',false,['deriveKey']);
    return await crypto.subtle.deriveKey(
      {name:'PBKDF2',salt,hash:'SHA-256',iterations:600000},base,
      {name:'AES-GCM',length:256},false,['wrapKey','unwrapKey']);
  } finally { bytes.fill(0); }
}

// This v1 format identifier is authenticated when unlocking existing signing keys.
function protection(iv,account,certificate) {
  return {name:'AES-GCM',iv,tagLength:128,additionalData:utf8.encode(JSON.stringify(['Inkstamp',1,account,certificate]))};
}

export async function generateIdentity(account,displayName,password) {
  const name = displayName.trim();
  if (!name || name.length > 64 || /[\u0000-\u001f\u007f]/.test(name)) throw Error('Enter a signer name of up to 64 characters.');
  if (password.trim().length < 15) throw Error('Use a passphrase of at least 15 characters.');
  const pair = await crypto.subtle.generateKey({...algorithm,modulusLength:3072,
    publicExponent:new Uint8Array([1,0,1])},true,['sign','verify']);
  const cert = new Certificate();
  cert.version = 2;
  const serial = random(16);
  serial[0] = (serial[0] & 0x7f) || 1;
  cert.serialNumber = new asn.Integer({valueHex:serial.buffer});
  const subject = new AttributeTypeAndValue({type:'2.5.4.3',value:new asn.Utf8String({value:name})});
  cert.subject.typesAndValues.push(subject);
  cert.issuer.typesAndValues.push(subject);
  cert.notBefore.value = new Date(Date.now()-60000);
  cert.notAfter.value = new Date();
  cert.notAfter.value.setUTCFullYear(cert.notAfter.value.getUTCFullYear()+3);
  cert.extensions = [
    new Extension({extnID:'2.5.29.19',critical:true,extnValue:new BasicConstraints({cA:false}).toSchema().toBER(false)}),
    new Extension({extnID:'2.5.29.15',critical:true,extnValue:new asn.BitString({
      unusedBits:7,valueHex:new Uint8Array([128]).buffer}).toBER(false)})
  ];
  await cert.subjectPublicKeyInfo.importKey(pair.publicKey);
  await cert.sign(pair.privateKey,'SHA-256');
  const certificate = b64(cert.toSchema().toBER(false));
  const salt = random(16), iv = random(12);
  const encrypted = await crypto.subtle.wrapKey('pkcs8',pair.privateKey,await wrappingKey(password,salt),
    protection(iv,account,certificate));
  const envelope = {version:1,certificate,salt:b64(salt),iv:b64(iv),encryptedPrivateKey:b64(encrypted)};
  await describe(envelope);
  return envelope;
}

async function parseCertificate(envelope) {
  const cert = Certificate.fromBER(unb64(envelope.certificate).buffer);
  if (envelope.version !== 1 || !await cert.verify()) throw Error('Invalid signing certificate.');
  return cert;
}

export async function describe(envelope) {
  const cert = await parseCertificate(envelope);
  const name = cert.subject.typesAndValues.find(field=>field.type === '2.5.4.3')?.value.valueBlock.value;
  if (!name) throw Error('The certificate is missing its signer name.');
  return {name,expires:cert.notAfter.value,
    fingerprint:hex(await digest(unb64(envelope.certificate))).match(/.{2}/g).join(':')};
}

async function unlock(envelope,account,password) {
  try {
    return await crypto.subtle.unwrapKey('pkcs8',unb64(envelope.encryptedPrivateKey),
      await wrappingKey(password,unb64(envelope.salt)),
      protection(unb64(envelope.iv),account,envelope.certificate),algorithm,false,['sign']);
  } catch { throw Error('Unable to unlock this key. Check your passphrase and the signing key file in your Google Drive.'); }
}

// Verify an import in this browser before allowing it to become the active key.
export async function verifyImport(envelope,account,password) {
  let key;
  try { key = await unlock(envelope,account,password); }
  catch { throw Error('Could not unlock this backup. Check the original passphrase and Google account.'); }
  const cert = await parseCertificate(envelope);
  const now = new Date();
  if (now < cert.notBefore.value || now > cert.notAfter.value) throw Error('Check the certificate dates and your device clock.');
  const pub = await crypto.subtle.importKey('spki',cert.subjectPublicKeyInfo.toSchema().toBER(false),algorithm,false,['verify']);
  const challenge = random(32);
  if (key.algorithm.modulusLength !== 3072 || pub.algorithm.modulusLength !== 3072 ||
      !await crypto.subtle.verify(algorithm,pub,await crypto.subtle.sign(algorithm,key,challenge),challenge)) {
    throw Error('The signing key and its certificate do not match.');
  }
  return describe(envelope);
}

async function detachedSignature(bytes,privateKey,certificate,now) {
  const attrs = new SignedAndUnsignedAttributes({type:0,attributes:[
    new Attribute({type:'1.2.840.113549.1.9.3',values:[new asn.ObjectIdentifier({value:id_ContentType_Data})]}),
    new Attribute({type:'1.2.840.113549.1.9.5',values:[new asn.UTCTime({valueDate:now})]}),
    new Attribute({type:'1.2.840.113549.1.9.4',values:[new asn.OctetString({valueHex:await digest(bytes)})]})
  ]});
  const cms = new SignedData({
    version:1,certificates:[certificate],encapContentInfo:new EncapsulatedContentInfo({eContentType:id_ContentType_Data}),
    signerInfos:[new SignerInfo({version:1,signedAttrs:attrs,
      sid:new IssuerAndSerialNumber({issuer:certificate.issuer,serialNumber:certificate.serialNumber})})]
  });
  await cms.sign(privateKey,0,'SHA-256',bytes.buffer);
  const der = new ContentInfo({contentType:id_ContentType_SignedData,content:cms.toSchema()}).toSchema().toBER(false);
  const parsed = new SignedData({schema:ContentInfo.fromBER(der).content});
  if (!await parsed.verify({signer:0,data:bytes.buffer,checkChain:false})) throw Error('PDF signature verification failed.');
  return der;
}

// Build the invisible signature field separately from the optional visible handwriting.
// Reserve a fixed-size /Contents so writing the detached CMS never shifts the xref table.
async function reserveSignature(doc,lib,name,now,email) {
  const {PDFString,PDFHexString,PDFName,PDFNumber,PDFInvalidObject} = lib;
  const ctx = doc.context, page = doc.getPage(0);
  const marker = '[0 '+hex(random(24))+']';
  const capacity = 16384;
  const value = ctx.register(ctx.obj({
    Type:'Sig',Filter:'Adobe.PPKLite',SubFilter:'adbe.pkcs7.detached',
    ByteRange:PDFInvalidObject.of(utf8.encode(marker)),Contents:PDFHexString.of('0'.repeat(capacity)),
    Name:PDFHexString.fromText(name),M:PDFString.fromDate(now),
    Reason:email ? PDFHexString.fromText('Signed with HuyStamp using '+email+' (self-signed certificate)')
      : PDFString.of('Signed with a self-signed HuyStamp certificate'),
    ...(email ? {ContactInfo:PDFHexString.fromText(email)} : {})
  }));
  const field = ctx.register(ctx.obj({Type:'Annot',Subtype:'Widget',FT:'Sig',Rect:[0,0,0,0],
    T:PDFString.of('HuyStamp_'+hex(random(8))),V:value,P:page.ref,F:132}));
  page.node.addAnnot(field);
  const form = doc.catalog.getOrCreateAcroForm();
  form.addField(field);
  form.dict.set(PDFName.of('SigFlags'),PDFNumber.of(3));
  const pdf = await doc.save({useObjectStreams:false,updateFieldAppearances:false});
  const text = new TextDecoder('latin1',{ignoreBOM:true}).decode(pdf);
  const offset = text.indexOf(marker);
  const start = offset + marker.length + '\n/Contents '.length;
  const end = start + capacity + 2;
  if (offset < 0 || text.lastIndexOf(marker)!==offset ||
      text.slice(offset+marker.length,start)!=='\n/Contents ' || pdf[start]!==60 || pdf[end-1]!==62) {
    throw Error('Could not prepare the PDF signature field.');
  }
  const range = '[0 '+start+' '+end+' '+(pdf.length-end)+']';
  if (range.length > marker.length) throw Error('This PDF is too large to sign.');
  pdf.set(utf8.encode(range.padEnd(marker.length)),offset);
  const bytes = new Uint8Array(start + pdf.length-end);
  bytes.set(pdf.subarray(0,start));
  bytes.set(pdf.subarray(end),start);
  return {pdf,bytes,start,capacity};
}

export async function signDocument(doc,lib,account,envelope,password,includeEmail=false) {
  const cert = await parseCertificate(envelope);
  const now = new Date();
  if (now < cert.notBefore.value || now > cert.notAfter.value) throw Error('Check your device clock and certificate expiration.');
  const privateKey = await unlock(envelope,account,password);
  const name = cert.subject.typesAndValues.find(field=>field.type === '2.5.4.3').value.valueBlock.value;
  const {pdf,bytes,start,capacity} = await reserveSignature(doc,lib,name,now,includeEmail === true ? account : null);
  const signature = hex(await detachedSignature(bytes,privateKey,cert,now));
  if (signature.length > capacity) throw Error('Certificate is too large for this PDF.');
  pdf.set(utf8.encode(signature),start+1);
  return pdf;
}
