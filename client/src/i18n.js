// Interface language. English text is the key, so anything without a translation still reads well.
const T = {
  Dashboard: ['डैशबोर्ड', 'ড্যাশবোর্ড', 'Panel', 'Tableau de bord'], Queries: ['पूछताछ', 'জিজ্ঞাসা', 'Consultas', 'Demandes'], Tasks: ['कार्य', 'কাজ', 'Tareas', 'Tâches'], Inbox: ['इनबॉक्स', 'ইনবক্স', 'Bandeja', 'Messages'], Calls: ['कॉल', 'কল', 'Llamadas', 'Appels'],
  Customers: ['ग्राहक', 'গ্রাহক', 'Clientes', 'Clients'], Packages: ['पैकेज', 'প্যাকেজ', 'Paquetes', 'Forfaits'], Itineraries: ['यात्रा कार्यक्रम', 'ভ্রমণসূচি', 'Itinerarios', 'Itinéraires'], Quotations: ['कोटेशन', 'কোটেশন', 'Cotizaciones', 'Devis'], Bookings: ['बुकिंग', 'বুকিং', 'Reservas', 'Réservations'],
  Hotels: ['होटल', 'হোটেল', 'Hoteles', 'Hôtels'], Transport: ['परिवहन', 'পরিবহন', 'Transporte', 'Transport'], Activities: ['गतिविधियाँ', 'কার্যক্রম', 'Actividades', 'Activités'], 'Group departures': ['समूह प्रस्थान', 'গ্রুপ যাত্রা', 'Salidas grupales', 'Départs de groupe'], 'Flights & tickets': ['उड़ान और टिकट', 'ফ্লাইট ও টিকিট', 'Vuelos y billetes', 'Vols et billets'], 'Visa & insurance': ['वीज़ा और बीमा', 'ভিসা ও বিমা', 'Visado y seguro', 'Visa et assurance'], Suppliers: ['आपूर्तिकर्ता', 'সরবরাহকারী', 'Proveedores', 'Fournisseurs'],
  Operations: ['संचालन', 'অপারেশন', 'Operaciones', 'Opérations'], Finance: ['वित्त', 'অর্থ', 'Finanzas', 'Finances'], Marketing: ['मार्केटिंग', 'মার্কেটিং', 'Marketing', 'Marketing'], Staff: ['कर्मचारी', 'কর্মী', 'Personal', 'Équipe'], 'Staff tracking': ['कर्मचारी ट्रैकिंग', 'কর্মী ট্র্যাকিং', 'Seguimiento', 'Suivi'], Automation: ['ऑटोमेशन', 'স্বয়ংক্রিয়তা', 'Automatización', 'Automatisation'], Approvals: ['स्वीकृतियाँ', 'অনুমোদন', 'Aprobaciones', 'Validations'], 'Feedback & tickets': ['प्रतिक्रिया और टिकट', 'মতামত ও টিকিট', 'Opiniones e incidencias', 'Avis et tickets'], Agents: ['एजेंट', 'এজেন্ট', 'Agentes', 'Agents'], Documents: ['दस्तावेज़', 'নথি', 'Documentos', 'Documents'], Reports: ['रिपोर्ट', 'রিপোর্ট', 'Informes', 'Rapports'], Settings: ['सेटिंग्स', 'সেটিংস', 'Ajustes', 'Paramètres'],
  Sales: ['बिक्री', 'বিক্রয়', 'Ventas', 'Ventes'], Products: ['उत्पाद', 'পণ্য', 'Productos', 'Produits'], Trips: ['यात्राएँ', 'ভ্রমণ', 'Viajes', 'Voyages'], Manage: ['प्रबंधन', 'ব্যবস্থাপনা', 'Gestión', 'Gestion'], More: ['और', 'আরও', 'Más', 'Plus'],
  Save: ['सहेजें', 'সংরক্ষণ', 'Guardar', 'Enregistrer'], Cancel: ['रद्द करें', 'বাতিল', 'Cancelar', 'Annuler'], Close: ['बंद करें', 'বন্ধ করুন', 'Cerrar', 'Fermer'], Delete: ['हटाएँ', 'মুছুন', 'Eliminar', 'Supprimer'], Edit: ['बदलें', 'সম্পাদনা', 'Editar', 'Modifier'], Add: ['जोड़ें', 'যোগ করুন', 'Añadir', 'Ajouter'], Send: ['भेजें', 'পাঠান', 'Enviar', 'Envoyer'], Search: ['खोजें', 'খুঁজুন', 'Buscar', 'Rechercher'], Export: ['निर्यात', 'এক্সপোর্ট', 'Exportar', 'Exporter'], Import: ['आयात', 'ইমপোর্ট', 'Importar', 'Importer'], Yes: ['हाँ', 'হ্যাঁ', 'Sí', 'Oui'], No: ['नहीं', 'না', 'No', 'Non'], Saved: ['सहेजा गया', 'সংরক্ষিত', 'Guardado', 'Enregistré'], Deleted: ['हटाया गया', 'মুছে ফেলা হয়েছে', 'Eliminado', 'Supprimé'], Copied: ['कॉपी हो गया', 'কপি হয়েছে', 'Copiado', 'Copié'],
  Name: ['नाम', 'নাম', 'Nombre', 'Nom'], Mobile: ['मोबाइल', 'মোবাইল', 'Móvil', 'Mobile'], Email: ['ईमेल', 'ইমেইল', 'Correo', 'E-mail'], Status: ['स्थिति', 'অবস্থা', 'Estado', 'Statut'], Date: ['तारीख', 'তারিখ', 'Fecha', 'Date'], Amount: ['राशि', 'পরিমাণ', 'Importe', 'Montant'], Destination: ['गंतव्य', 'গন্তব্য', 'Destino', 'Destination'], Destinations: ['गंतव्य', 'গন্তব্য', 'Destinos', 'Destinations'], 'Travel date': ['यात्रा तिथि', 'ভ্রমণের তারিখ', 'Fecha de viaje', 'Date de voyage'], Adults: ['वयस्क', 'প্রাপ্তবয়স্ক', 'Adultos', 'Adultes'], Children: ['बच्चे', 'শিশু', 'Niños', 'Enfants'], Nights: ['रातें', 'রাত', 'Noches', 'Nuits'], Source: ['स्रोत', 'উৎস', 'Origen', 'Source'], Stage: ['चरण', 'ধাপ', 'Etapa', 'Étape'], Owner: ['ज़िम्मेदार', 'দায়িত্বে', 'Responsable', 'Responsable'], Consultant: ['सलाहकार', 'পরামর্শক', 'Asesor', 'Conseiller'], Customer: ['ग्राहक', 'গ্রাহক', 'Cliente', 'Client'], Notes: ['नोट्स', 'নোট', 'Notas', 'Notes'], Total: ['कुल', 'মোট', 'Total', 'Total'], Paid: ['भुगतान किया', 'পরিশোধিত', 'Pagado', 'Payé'], Balance: ['बकाया', 'বাকি', 'Saldo', 'Solde'], Branch: ['शाखा', 'শাখা', 'Sucursal', 'Agence'], Team: ['टीम', 'দল', 'Equipo', 'Équipe'], Type: ['प्रकार', 'ধরন', 'Tipo', 'Type'], City: ['शहर', 'শহর', 'Ciudad', 'Ville'],
  'New query': ['नई पूछताछ', 'নতুন জিজ্ঞাসা', 'Nueva consulta', 'Nouvelle demande'], 'New task': ['नया कार्य', 'নতুন কাজ', 'Nueva tarea', 'Nouvelle tâche'], 'Sign in': ['साइन इन', 'সাইন ইন', 'Entrar', 'Se connecter'], 'Sign out': ['साइन आउट', 'সাইন আউট', 'Salir', 'Se déconnecter'], Password: ['पासवर्ड', 'পাসওয়ার্ড', 'Contraseña', 'Mot de passe'], Notifications: ['सूचनाएँ', 'বিজ্ঞপ্তি', 'Notificaciones', 'Notifications'], 'My profile': ['मेरी प्रोफ़ाइल', 'আমার প্রোফাইল', 'Mi perfil', 'Mon profil'], 'Check in': ['चेक इन', 'চেক ইন', 'Registrar entrada', 'Pointer'], 'Check out': ['चेक आउट', 'চেক আউট', 'Registrar salida', 'Départ'], Overview: ['सारांश', 'সারাংশ', 'Resumen', 'Aperçu'], Timeline: ['समयरेखा', 'টাইমলাইন', 'Cronología', 'Chronologie'], Payments: ['भुगतान', 'পেমেন্ট', 'Pagos', 'Paiements'], Travellers: ['यात्री', 'ভ্রমণকারী', 'Viajeros', 'Voyageurs'], Services: ['सेवाएँ', 'সেবা', 'Servicios', 'Services'], Today: ['आज', 'আজ', 'Hoy', "Aujourd'hui"], Overdue: ['समय बीत गया', 'মেয়াদ পেরিয়েছে', 'Vencido', 'En retard'], Revenue: ['राजस्व', 'আয়', 'Ingresos', 'Revenu'], Margin: ['मार्जिन', 'মার্জিন', 'Margen', 'Marge'], Pipeline: ['पाइपलाइन', 'পাইপলাইন', 'Embudo', 'Pipeline'],
  now: ['अभी', 'এখন', 'ahora', 'maintenant'], 'Nothing here yet': ['अभी कुछ नहीं है', 'এখনও কিছু নেই', 'Todavía no hay nada', "Rien pour l'instant"], New: ['नया', 'নতুন', 'Nuevo', 'Nouveau'], Active: ['सक्रिय', 'সক্রিয়', 'Activo', 'Actif'], Pending: ['लंबित', 'অপেক্ষমাণ', 'Pendiente', 'En attente'], Confirmed: ['पुष्ट', 'নিশ্চিত', 'Confirmado', 'Confirmé'], Completed: ['पूर्ण', 'সম্পন্ন', 'Completado', 'Terminé'], Cancelled: ['रद्द', 'বাতিল', 'Cancelado', 'Annulé'], Draft: ['ड्राफ़्ट', 'খসড়া', 'Borrador', 'Brouillon'], Sent: ['भेजा गया', 'পাঠানো হয়েছে', 'Enviado', 'Envoyé'], Accepted: ['स्वीकृत', 'গৃহীত', 'Aceptado', 'Accepté']
};
const NE = {
  Dashboard: 'ड्यासबोर्ड', Queries: 'सोधपुछ', Tasks: 'कामहरू', Inbox: 'इनबक्स', Calls: 'कलहरू', Customers: 'ग्राहकहरू', Packages: 'प्याकेजहरू', Itineraries: 'यात्रा तालिका', Quotations: 'कोटेसनहरू', Bookings: 'बुकिङहरू', Hotels: 'होटलहरू', Transport: 'यातायात',
  Activities: 'गतिविधिहरू', 'Group departures': 'समूह यात्रा', 'Flights & tickets': 'उडान र टिकट', 'Visa & insurance': 'भिसा र बीमा', Suppliers: 'आपूर्तिकर्ता', Operations: 'सञ्चालन', Finance: 'वित्त', Marketing: 'मार्केटिङ', Staff: 'कर्मचारी', 'Staff tracking': 'कर्मचारी ट्र्याकिङ', Automation: 'स्वचालन', Approvals: 'स्वीकृति',
  'Feedback & tickets': 'प्रतिक्रिया र गुनासो', Agents: 'एजेन्टहरू', Documents: 'कागजातहरू', Reports: 'रिपोर्टहरू', Settings: 'सेटिङ', Sales: 'बिक्री', Products: 'उत्पादनहरू', Trips: 'यात्राहरू', Manage: 'व्यवस्थापन', More: 'थप', Save: 'सुरक्षित गर्नुहोस्', Cancel: 'रद्द गर्नुहोस्',
  Close: 'बन्द गर्नुहोस्', Delete: 'मेटाउनुहोस्', Edit: 'सम्पादन', Add: 'थप्नुहोस्', Send: 'पठाउनुहोस्', Search: 'खोज्नुहोस्', Export: 'निर्यात', Import: 'आयात', Yes: 'हो', No: 'होइन', Saved: 'सुरक्षित भयो', Deleted: 'मेटियो',
  Copied: 'प्रतिलिपि भयो', Name: 'नाम', Mobile: 'मोबाइल', Email: 'इमेल', Status: 'स्थिति', Date: 'मिति', Amount: 'रकम', Destination: 'गन्तव्य', Destinations: 'गन्तव्यहरू', 'Travel date': 'यात्रा मिति', Adults: 'वयस्क', Children: 'बालबालिका',
  Nights: 'रात', Source: 'स्रोत', Stage: 'चरण', Owner: 'जिम्मेवार', Consultant: 'सल्लाहकार', Customer: 'ग्राहक', Notes: 'टिप्पणी', Total: 'जम्मा', Paid: 'भुक्तानी भयो', Balance: 'बाँकी', Branch: 'शाखा', Team: 'टोली',
  Type: 'प्रकार', City: 'सहर', 'New query': 'नयाँ सोधपुछ', 'New task': 'नयाँ काम', 'Sign in': 'साइन इन', 'Sign out': 'साइन आउट', Password: 'पासवर्ड', Notifications: 'सूचनाहरू', 'My profile': 'मेरो प्रोफाइल', 'Check in': 'चेक इन', 'Check out': 'चेक आउट', Overview: 'सारांश',
  Timeline: 'समयरेखा', Payments: 'भुक्तानीहरू', Travellers: 'यात्रुहरू', Services: 'सेवाहरू', Today: 'आज', Overdue: 'म्याद नाघेको', Revenue: 'आम्दानी', Margin: 'मार्जिन', Pipeline: 'पाइपलाइन', now: 'अहिले', 'Nothing here yet': 'अहिलेसम्म केही छैन', New: 'नयाँ',
  Active: 'सक्रिय', Pending: 'बाँकी', Confirmed: 'पुष्टि भयो', Completed: 'सम्पन्न', Cancelled: 'रद्द', Draft: 'मस्यौदा', Sent: 'पठाइयो', Accepted: 'स्वीकृत'
};
const I = { hi: 0, bn: 1, es: 2, fr: 3 }; let lang = 'en';
// Added with cash and bank, vendor prices, passports, driver jobs and company accounts: Hindi, Bangla, Spanish, French, Nepali.
const MORE = {
  'New sale': ['नई बिक्री', 'নতুন বিক্রয়', 'Nueva venta', 'Nouvelle vente', 'नयाँ बिक्री'],
  'Cash and bank': ['नकद और बैंक', 'নগদ ও ব্যাংক', 'Caja y banco', 'Caisse et banque', 'नगद र बैंक'],
  'Vendor prices': ['वेंडर के दाम', 'ভেন্ডরের দাম', 'Precios de proveedores', 'Prix fournisseurs', 'विक्रेताको मूल्य'],
  'Sent by vendors': ['वेंडर से आए', 'ভেন্ডর থেকে পাঠানো', 'Enviados por proveedores', 'Envoyés par les fournisseurs', 'विक्रेताले पठाएका'],
  'My prices': ['मेरे दाम', 'আমার দাম', 'Mis precios', 'Mes prix', 'मेरो मूल्य'],
  'Add a price': ['दाम जोड़ें', 'দাম যোগ করুন', 'Añadir precio', 'Ajouter un prix', 'मूल्य थप्नुहोस्'],
  'Send to the agency': ['एजेंसी को भेजें', 'এজেন্সিতে পাঠান', 'Enviar a la agencia', 'Envoyer à l’agence', 'एजेन्सीमा पठाउनुहोस्'],
  'Approve': ['मंज़ूर करें', 'অনুমোদন', 'Aprobar', 'Approuver', 'स्वीकृत गर्नुहोस्'],
  'Reject': ['अस्वीकार करें', 'বাতিল', 'Rechazar', 'Refuser', 'अस्वीकार गर्नुहोस्'],
  'Passports we hold': ['हमारे पास पासपोर्ट', 'আমাদের কাছে থাকা পাসপোর্ট', 'Pasaportes en custodia', 'Passeports en notre possession', 'हामीसँग भएका राहदानी'],
  'Passports received': ['पासपोर्ट मिले', 'পাসপোর্ট গ্রহণ', 'Pasaportes recibidos', 'Passeports reçus', 'राहदानी प्राप्त'],
  'Passports': ['पासपोर्ट', 'পাসপোর্ট', 'Pasaportes', 'Passeports', 'राहदानी'],
  'In our office': ['हमारे कार्यालय में', 'আমাদের অফিসে', 'En nuestra oficina', 'Dans notre bureau', 'हाम्रो कार्यालयमा'],
  'With a visa agent': ['वीज़ा एजेंट के पास', 'ভিসা এজেন্টের কাছে', 'Con un gestor de visados', 'Chez un agent de visa', 'भिसा एजेन्टसँग'],
  'At the embassy': ['दूतावास में', 'দূতাবাসে', 'En la embajada', 'À l’ambassade', 'दूतावासमा'],
  'On the way': ['रास्ते में', 'পথে আছে', 'En camino', 'En route', 'बाटोमा'],
  'With the customer': ['ग्राहक के पास', 'গ্রাহকের কাছে', 'Con el cliente', 'Chez le client', 'ग्राहकसँग'],
  'Move': ['आगे भेजें', 'সরান', 'Mover', 'Déplacer', 'सार्नुहोस्'],
  'History': ['इतिहास', 'ইতিহাস', 'Historial', 'Historique', 'इतिहास'],
  'Receipt': ['रसीद', 'রসিদ', 'Recibo', 'Reçu', 'रसिद'],
  'Job page': ['काम का पेज', 'কাজের পাতা', 'Página de trabajos', 'Page des missions', 'कामको पृष्ठ'],
  'Send job': ['काम भेजें', 'কাজ পাঠান', 'Enviar trabajo', 'Envoyer la mission', 'काम पठाउनुहोस्'],
  'Send again': ['फिर भेजें', 'আবার পাঠান', 'Enviar de nuevo', 'Renvoyer', 'फेरि पठाउनुहोस्'],
  'Accepted': ['स्वीकार किया', 'গৃহীত', 'Aceptado', 'Accepté', 'स्वीकार गरियो'],
  'Guests picked up': ['मेहमान गाड़ी में', 'অতিথি তোলা হয়েছে', 'Huéspedes recogidos', 'Clients pris en charge', 'पाहुना लिइयो'],
  'Finished': ['पूरा हुआ', 'শেষ হয়েছে', 'Terminado', 'Terminé', 'सकियो'],
  'Cannot do it': ['नहीं कर सकते', 'করতে পারবেন না', 'No puede', 'Ne peut pas', 'गर्न सक्दैन'],
  'Company account': ['कंपनी खाता', 'কোম্পানির হিসাব', 'Cuenta de empresa', 'Compte société', 'कम्पनी खाता'],
  'Credit limit': ['उधार सीमा', 'ক্রেডিট সীমা', 'Límite de crédito', 'Plafond de crédit', 'उधारो सीमा'],
  'Used': ['इस्तेमाल', 'ব্যবহৃত', 'Usado', 'Utilisé', 'प्रयोग भएको'],
  'Still free': ['बाकी', 'বাকি আছে', 'Disponible', 'Disponible', 'बाँकी'],
  'Overdue': ['देय तिथि पार', 'মেয়াদোত্তীর্ণ', 'Vencido', 'En retard', 'म्याद नाघेको'],
  'Money received': ['पैसा मिला', 'টাকা পাওয়া গেছে', 'Dinero recibido', 'Argent reçu', 'रकम प्राप्त'],
  'Statement': ['विवरणी', 'বিবরণী', 'Estado de cuenta', 'Relevé', 'विवरण'],
  'Month': ['महीना', 'মাস', 'Mes', 'Mois', 'महिना'],
  'Billed to': ['बिल किसके नाम', 'বিল যার নামে', 'Facturado a', 'Facturé à', 'बिल कसको नाममा'],
  'Bill to a company': ['कंपनी के खाते में डालें', 'কোম্পানির নামে বিল করুন', 'Facturar a una empresa', 'Facturer à une société', 'कम्पनीको नाममा बिल'],
  'To pay': ['देना है', 'পরিশোধযোগ্য', 'Por pagar', 'À payer', 'तिर्न बाँकी'],
  'Paid to you': ['आपको भुगतान', 'আপনাকে পরিশোধ', 'Pagado a usted', 'Payé à vous', 'तपाईंलाई भुक्तानी'],
};
for (const [k, [hi, bn, es, fr, ne]] of Object.entries(MORE)) { T[k] ||= [hi, bn, es, fr]; NE[k] ||= ne; }
export const setLang = l => { lang = l || 'en'; document.documentElement.lang = lang; };
export const t = s => (lang === 'en' || typeof s !== 'string' ? s : lang === 'ne' ? NE[s] || s : T[s]?.[I[lang]] || s);
