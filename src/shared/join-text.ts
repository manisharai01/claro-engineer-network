import { POLICY, type OfferItemKey } from './policy.ts'

/**
 * Texts of the join page and the leaderboard. They are fixed and not written by the AI, because
 * consent has to say exactly what happens. A native speaker should read the regional ones before real use.
 */
export type Lang = 'en' | 'te' | 'hi' | 'mr'
export const LANG_NAME: Record<Lang, string> = { en: 'English', te: 'తెలుగు', hi: 'हिन्दी', mr: 'मराठी' }

type Skill = 'rooftop' | 'ground' | 'pumps' | 'electrical' | 'structure' | 'net_metering' | 'maintenance' | 'sales'
type Reason = 'offer' | 'trust' | 'time' | 'other_company' | 'page' | 'other'
type Level = 'Starter' | 'Silver' | 'Gold'

export interface JoinText {
  demo: string; hello: string; title: string; intro: string; get: string
  offer: Record<OfferItemKey, string>
  noPromise: string; name: string; phone: string; kind: string
  kinds: Record<'freelancer' | 'contractor' | 'agency', string>
  district: string; years: string; skills: string; skill: Record<Skill, string>; friendCode: string
  consent: string; showMe: string; noDocs: string; submit: string; no: string; why: string; reason: Record<Reason, string>
  goodbye: string; closed: string; joined: string; openBoard: string; choose: string; wait: string
  errName: string; errPhone: string; errYears: string; errConsent: string; errFriend: string; errUsed: string; errFull: string
  board: string; rank: string; points: string; level: string; benefitsOf: string; toNext: string; earn: string
  earnBy: Record<'joined' | 'profile' | 'training' | 'friend', string>
  code: string; codeHelp: string; hidden: string; forget: string; forgetSure: string; forgotten: string; you: string
  levels: Record<Level, string>; benefits: Record<Level, string>
}

/** What the server can refuse when somebody joins. */
export type JoinError = 'closed' | 'errFriend' | 'errUsed' | 'errFull'

/** One line of the offer, for example "Joining kit: insulated gloves, a line tester and an ID card". */
export const offerLine = (t: JoinText, item: OfferItemKey, qty: number) =>
  t.offer[item].replace('{amount}', String(POLICY.offerItems[item].unitCost)).replace('{n}', String(qty)) + (item === 'training' && qty > 1 ? ` × ${qty}` : '')

export const TEXT: Record<Lang, JoinText> = {
  en: {
    demo: 'This is a demo for a hiring assignment. It is not an official Claro Energy page and there is no real offer.',
    hello: 'Hello {name}', title: 'Join the solar engineer network', intro: 'You are listed for solar jobs in your district. Joining is free.', get: 'What you get when you join',
    offer: {
      joining_kit: 'Joining kit: insulated gloves, a line tester and an ID card',
      training: 'Half-day training on subsidy paperwork and net metering, with a certificate',
      referral_bonus: '₹{amount} for each engineer you bring who joins and passes the check, up to {n}',
      faster_payment: 'Payment within 3 working days after a job is signed off',
    },
    noPromise: 'We cannot promise a number of jobs or an income.', name: 'Your name', phone: 'Mobile number', kind: 'How you work',
    kinds: { freelancer: 'On my own', contractor: 'Small contractor', agency: 'Agency or company' },
    district: 'District', years: 'Years of experience', skills: 'What you do',
    skill: { rooftop: 'Rooftop solar', ground: 'Ground-mounted solar', pumps: 'Solar pumps', electrical: 'Electrical work', structure: 'Structure and fabrication', net_metering: 'Net metering paperwork', maintenance: 'Service and repair', sales: 'Sales and site survey' },
    friendCode: 'Code from a friend (if you have one)',
    consent: 'I agree that my name, mobile number, district and work details are stored, so that the team can contact me about solar jobs. I can have them deleted at any time.',
    showMe: 'You may show my first name, level and points on the leaderboard of my district. My phone number is never shown.',
    noDocs: 'We do not ask for Aadhaar, PAN or bank details.', submit: 'Join', no: 'No, thanks', why: 'Would you tell us why?',
    reason: { offer: 'The offer does not suit me', trust: 'I do not trust this message', time: 'I have no time now', other_company: 'I work with another company', page: 'This page was hard to use', other: 'Another reason' },
    goodbye: 'All right. We will not write to you again.', closed: 'This offer is closed.', joined: 'You have joined. Thank you!', openBoard: 'See the leaderboard', choose: 'Please choose', wait: 'Please wait…',
    errName: 'Please write your name.', errPhone: 'Please write a 10-digit mobile number.', errYears: 'Please write the years as a whole number from 0 to 60, or leave the field empty.', errConsent: 'Please agree, or close the page.',
    errFriend: 'We do not know this code. Please check it, or leave the field empty.', errUsed: 'This mobile number has already joined.', errFull: 'All places of this offer are taken.',
    board: 'Leaderboard {district}', rank: 'Your place', points: 'points', level: 'Level', benefitsOf: 'Your benefits', toNext: '{n} more points to {level}', earn: 'How to get points',
    earnBy: { joined: 'For joining', profile: 'For telling us your experience and work', training: 'For finishing the training', friend: 'When a friend joins with your code' },
    code: 'Your code', codeHelp: 'A friend writes this code when joining.', hidden: '{n} more members chose not to be shown.', forget: 'Delete my data', forgetSure: 'Your details and points are deleted at once. Go on?', forgotten: 'Your data is deleted.', you: 'you',
    levels: { Starter: 'Starter', Silver: 'Silver', Gold: 'Gold' },
    benefits: { Starter: 'The offer from the invitation', Silver: 'Faster payment on every job', Gold: 'First call on new jobs in the district' },
  },
  te: {
    demo: 'ఇది ఒక ఉద్యోగ పరీక్ష కోసం చేసిన డెమో. ఇది Claro Energy అధికారిక పేజీ కాదు, ఇందులో నిజమైన ఆఫర్ లేదు.',
    hello: 'నమస్తే {name} గారు', title: 'సోలార్ ఇంజనీర్ల నెట్‌వర్క్‌లో చేరండి', intro: 'మీ జిల్లాలోని సోలార్ పనుల జాబితాలో మీ పేరు ఉంటుంది. చేరడం ఉచితం.', get: 'చేరితే మీకు లభించేవి',
    offer: {
      joining_kit: 'జాయినింగ్ కిట్: ఇన్సులేటెడ్ గ్లోవ్స్, లైన్ టెస్టర్, ఐడీ కార్డ్',
      training: 'సబ్సిడీ పత్రాలు, నెట్ మీటరింగ్‌పై సగం రోజు శిక్షణ, సర్టిఫికెట్‌తో',
      referral_bonus: 'మీ ద్వారా చేరి, తనిఖీ పూర్తయిన ప్రతి ఇంజనీర్‌కు ₹{amount}, గరిష్ఠంగా {n} మంది',
      faster_payment: 'పని పూర్తయినట్లు ఆమోదం వచ్చాక 3 పని దినాల్లో చెల్లింపు',
    },
    noPromise: 'ఇన్ని పనులు లేదా ఇంత ఆదాయం వస్తుందని మేము హామీ ఇవ్వలేము.', name: 'మీ పేరు', phone: 'మొబైల్ నంబర్', kind: 'మీరు ఎలా పని చేస్తారు',
    kinds: { freelancer: 'స్వతంత్రంగా', contractor: 'చిన్న కాంట్రాక్టర్', agency: 'ఏజెన్సీ లేదా కంపెనీ' },
    district: 'జిల్లా', years: 'ఎన్ని సంవత్సరాల అనుభవం', skills: 'మీరు చేసే పనులు',
    skill: { rooftop: 'రూఫ్‌టాప్ సోలార్', ground: 'నేలపై అమర్చే సోలార్', pumps: 'సోలార్ పంపులు', electrical: 'ఎలక్ట్రికల్ పని', structure: 'స్ట్రక్చర్, ఫ్యాబ్రికేషన్', net_metering: 'నెట్ మీటరింగ్ పత్రాలు', maintenance: 'సర్వీస్, మరమ్మతులు', sales: 'అమ్మకాలు, సర్వే' },
    friendCode: 'స్నేహితుని కోడ్ (ఉంటే)',
    consent: 'నా పేరు, మొబైల్ నంబర్, జిల్లా, పని వివరాలను భద్రపరచి, సోలార్ పనుల గురించి నన్ను సంప్రదించడానికి నేను అంగీకరిస్తున్నాను. వాటిని ఎప్పుడైనా తొలగించమని కోరవచ్చు.',
    showMe: 'నా జిల్లా లీడర్‌బోర్డ్‌లో నా మొదటి పేరు, స్థాయి, పాయింట్లు చూపించవచ్చు. నా ఫోన్ నంబర్ ఎప్పుడూ చూపించరు.',
    noDocs: 'మేము ఆధార్, పాన్ లేదా బ్యాంక్ వివరాలు అడగము.', submit: 'చేరండి', no: 'వద్దు, ధన్యవాదాలు', why: 'కారణం చెబుతారా?',
    reason: { offer: 'ఈ ఆఫర్ నాకు సరిపోదు', trust: 'ఈ సందేశంపై నమ్మకం లేదు', time: 'ఇప్పుడు సమయం లేదు', other_company: 'వేరే కంపెనీతో పని చేస్తున్నాను', page: 'ఈ పేజీ వాడటం కష్టంగా ఉంది', other: 'వేరే కారణం' },
    goodbye: 'సరే. మేము మీకు మళ్లీ సందేశం పంపము.', closed: 'ఈ ఆఫర్ ముగిసింది.', joined: 'మీరు చేరారు. ధన్యవాదాలు!', openBoard: 'లీడర్‌బోర్డ్ చూడండి', choose: 'ఎంచుకోండి', wait: 'దయచేసి వేచి ఉండండి…',
    errName: 'దయచేసి మీ పేరు రాయండి.', errPhone: 'దయచేసి 10 అంకెల మొబైల్ నంబర్ రాయండి.', errYears: 'దయచేసి అనుభవం ఎన్ని సంవత్సరాలో 0 నుండి 60 వరకు పూర్తి సంఖ్యలో రాయండి, లేదా ఖాళీగా వదిలేయండి.', errConsent: 'దయచేసి అంగీకారం తెలపండి, లేదా పేజీని మూసివేయండి.',
    errFriend: 'ఈ కోడ్ మా దగ్గర లేదు. దయచేసి సరిచూసుకోండి, లేదా ఖాళీగా వదిలేయండి.', errUsed: 'ఈ మొబైల్ నంబర్‌తో ఇప్పటికే చేరారు.', errFull: 'ఈ ఆఫర్‌లో అన్ని స్థానాలు నిండిపోయాయి.',
    board: '{district} లీడర్‌బోర్డ్', rank: 'మీ స్థానం', points: 'పాయింట్లు', level: 'స్థాయి', benefitsOf: 'మీ ప్రయోజనాలు', toNext: '{level} స్థాయికి ఇంకా {n} పాయింట్లు', earn: 'పాయింట్లు ఎలా వస్తాయి',
    earnBy: { joined: 'చేరినందుకు', profile: 'అనుభవం, పనుల వివరాలు ఇచ్చినందుకు', training: 'శిక్షణ పూర్తి చేసినందుకు', friend: 'మీ కోడ్‌తో స్నేహితుడు చేరినప్పుడు' },
    code: 'మీ కోడ్', codeHelp: 'స్నేహితుడు చేరేటప్పుడు ఈ కోడ్ రాయాలి.', hidden: 'మరో {n} మంది తమ పేరు చూపించవద్దని కోరారు.', forget: 'నా వివరాలు తొలగించండి', forgetSure: 'మీ వివరాలు, పాయింట్లు వెంటనే తొలగిపోతాయి. కొనసాగించాలా?', forgotten: 'మీ వివరాలు తొలగించాము.', you: 'మీరు',
    levels: { Starter: 'ప్రారంభ', Silver: 'సిల్వర్', Gold: 'గోల్డ్' },
    benefits: { Starter: 'ఆహ్వానంలోని ఆఫర్', Silver: 'ప్రతి పనికి త్వరిత చెల్లింపు', Gold: 'జిల్లాలో కొత్త పనులకు మొదటి అవకాశం' },
  },
  hi: {
    demo: 'यह एक नौकरी के असाइनमेंट का डेमो है। यह Claro Energy का आधिकारिक पेज नहीं है और इसमें कोई असली ऑफ़र नहीं है।',
    hello: 'नमस्ते {name} जी', title: 'सोलर इंजीनियर नेटवर्क से जुड़ें', intro: 'आपके ज़िले के सोलर कामों की सूची में आपका नाम रहेगा। जुड़ना मुफ़्त है।', get: 'जुड़ने पर आपको मिलेगा',
    offer: {
      joining_kit: 'जॉइनिंग किट: इंसुलेटेड दस्ताने, लाइन टेस्टर और पहचान कार्ड',
      training: 'सब्सिडी के काग़ज़ात और नेट मीटरिंग पर आधे दिन की ट्रेनिंग, सर्टिफ़िकेट के साथ',
      referral_bonus: 'आपके ज़रिए जुड़ने और जाँच पूरी करने वाले हर इंजीनियर के लिए ₹{amount}, ज़्यादा से ज़्यादा {n} लोग',
      faster_payment: 'काम मंज़ूर होने के बाद 3 कार्य दिवस के अंदर भुगतान',
    },
    noPromise: 'हम काम की संख्या या कमाई का कोई वादा नहीं करते।', name: 'आपका नाम', phone: 'मोबाइल नंबर', kind: 'आप कैसे काम करते हैं',
    kinds: { freelancer: 'अकेले', contractor: 'छोटा ठेकेदार', agency: 'एजेंसी या कंपनी' },
    district: 'ज़िला', years: 'कितने साल का अनुभव', skills: 'आप कौन-से काम करते हैं',
    skill: { rooftop: 'रूफ़टॉप सोलर', ground: 'ज़मीन पर लगने वाला सोलर', pumps: 'सोलर पंप', electrical: 'बिजली का काम', structure: 'स्ट्रक्चर और फ़ैब्रिकेशन', net_metering: 'नेट मीटरिंग के काग़ज़ात', maintenance: 'सर्विस और मरम्मत', sales: 'बिक्री और सर्वे' },
    friendCode: 'दोस्त का कोड (अगर हो)',
    consent: 'मैं सहमत हूँ कि मेरा नाम, मोबाइल नंबर, ज़िला और काम की जानकारी रखी जाए, ताकि टीम सोलर कामों के बारे में मुझसे संपर्क कर सके। मैं इसे कभी भी हटवा सकता/सकती हूँ।',
    showMe: 'मेरे ज़िले के लीडरबोर्ड पर मेरा पहला नाम, लेवल और पॉइंट दिखाए जा सकते हैं। मेरा फ़ोन नंबर कभी नहीं दिखाया जाता।',
    noDocs: 'हम आधार, पैन या बैंक की जानकारी नहीं माँगते।', submit: 'जुड़ें', no: 'नहीं, धन्यवाद', why: 'क्या आप कारण बताएँगे?',
    reason: { offer: 'यह ऑफ़र मेरे काम का नहीं', trust: 'इस संदेश पर भरोसा नहीं', time: 'अभी समय नहीं है', other_company: 'दूसरी कंपनी के साथ काम करता/करती हूँ', page: 'यह पेज इस्तेमाल करना मुश्किल था', other: 'कोई और कारण' },
    goodbye: 'ठीक है। हम आपको फिर संदेश नहीं भेजेंगे।', closed: 'यह ऑफ़र बंद हो चुका है।', joined: 'आप जुड़ गए हैं। धन्यवाद!', openBoard: 'लीडरबोर्ड देखें', choose: 'चुनें', wait: 'कृपया रुकें…',
    errName: 'कृपया अपना नाम लिखें।', errPhone: 'कृपया 10 अंकों का मोबाइल नंबर लिखें।', errYears: 'कृपया अनुभव के साल 0 से 60 तक पूरी संख्या में लिखें, या खाली छोड़ दें।', errConsent: 'कृपया सहमति दें, या पेज बंद कर दें।',
    errFriend: 'यह कोड हमारे पास नहीं है। कृपया इसे जाँच लें, या खाली छोड़ दें।', errUsed: 'इस मोबाइल नंबर से पहले ही कोई जुड़ चुका है।', errFull: 'इस ऑफ़र की सभी जगहें भर चुकी हैं।',
    board: '{district} लीडरबोर्ड', rank: 'आपका स्थान', points: 'पॉइंट', level: 'लेवल', benefitsOf: 'आपके फ़ायदे', toNext: '{level} तक {n} पॉइंट और', earn: 'पॉइंट कैसे मिलते हैं',
    earnBy: { joined: 'जुड़ने पर', profile: 'अनुभव और काम बताने पर', training: 'ट्रेनिंग पूरी करने पर', friend: 'आपके कोड से दोस्त के जुड़ने पर' },
    code: 'आपका कोड', codeHelp: 'दोस्त जुड़ते समय यह कोड लिखे।', hidden: '{n} और सदस्यों ने अपना नाम न दिखाने को कहा है।', forget: 'मेरी जानकारी हटाएँ', forgetSure: 'आपकी जानकारी और पॉइंट तुरंत हट जाएँगे। आगे बढ़ें?', forgotten: 'आपकी जानकारी हटा दी गई है।', you: 'आप',
    levels: { Starter: 'शुरुआती', Silver: 'सिल्वर', Gold: 'गोल्ड' },
    benefits: { Starter: 'न्योते में दिया गया ऑफ़र', Silver: 'हर काम पर जल्दी भुगतान', Gold: 'ज़िले के नए कामों के लिए पहला मौका' },
  },
  mr: {
    demo: 'हा एका नोकरीच्या असाइनमेंटसाठी केलेला डेमो आहे. हे Claro Energy चे अधिकृत पान नाही आणि यात खरी ऑफर नाही.',
    hello: 'नमस्कार {name}', title: 'सोलर इंजिनिअर नेटवर्कमध्ये सामील व्हा', intro: 'तुमच्या जिल्ह्यातील सोलर कामांच्या यादीत तुमचे नाव राहील. सामील होणे मोफत आहे.', get: 'सामील झाल्यावर तुम्हाला मिळेल',
    offer: {
      joining_kit: 'जॉइनिंग किट: इन्सुलेटेड हातमोजे, लाइन टेस्टर आणि ओळखपत्र',
      training: 'सबसिडीची कागदपत्रे आणि नेट मीटरिंग यावर अर्ध्या दिवसाचे प्रशिक्षण, प्रमाणपत्रासह',
      referral_bonus: 'तुमच्यामुळे सामील होऊन तपासणी पूर्ण करणाऱ्या प्रत्येक इंजिनिअरसाठी ₹{amount}, जास्तीत जास्त {n} जण',
      faster_payment: 'कामाला मंजुरी मिळाल्यावर 3 कामाच्या दिवसांत पैसे',
    },
    noPromise: 'किती कामे मिळतील किंवा किती कमाई होईल याचे आम्ही वचन देत नाही.', name: 'तुमचे नाव', phone: 'मोबाइल नंबर', kind: 'तुम्ही कसे काम करता',
    kinds: { freelancer: 'स्वतंत्रपणे', contractor: 'लहान ठेकेदार', agency: 'एजन्सी किंवा कंपनी' },
    district: 'जिल्हा', years: 'किती वर्षांचा अनुभव', skills: 'तुम्ही कोणती कामे करता',
    skill: { rooftop: 'रूफटॉप सोलर', ground: 'जमिनीवरील सोलर', pumps: 'सोलर पंप', electrical: 'इलेक्ट्रिकल काम', structure: 'स्ट्रक्चर आणि फॅब्रिकेशन', net_metering: 'नेट मीटरिंगची कागदपत्रे', maintenance: 'सर्व्हिस आणि दुरुस्ती', sales: 'विक्री आणि सर्व्हे' },
    friendCode: 'मित्राचा कोड (असल्यास)',
    consent: 'माझे नाव, मोबाइल नंबर, जिल्हा आणि कामाची माहिती साठवून टीमने सोलर कामांबद्दल माझ्याशी संपर्क साधावा, यास माझी संमती आहे. ही माहिती मी केव्हाही हटवू शकतो/शकते.',
    showMe: 'माझ्या जिल्ह्याच्या लीडरबोर्डवर माझे पहिले नाव, स्तर आणि गुण दाखवू शकता. माझा फोन नंबर कधीही दाखवला जात नाही.',
    noDocs: 'आम्ही आधार, पॅन किंवा बँकेची माहिती मागत नाही.', submit: 'सामील व्हा', no: 'नको, धन्यवाद', why: 'कारण सांगाल का?',
    reason: { offer: 'ही ऑफर माझ्यासाठी योग्य नाही', trust: 'या संदेशावर विश्वास नाही', time: 'सध्या वेळ नाही', other_company: 'दुसऱ्या कंपनीसोबत काम करतो/करते', page: 'हे पान वापरणे कठीण होते', other: 'दुसरे कारण' },
    goodbye: 'ठीक आहे. आम्ही तुम्हाला पुन्हा संदेश पाठवणार नाही.', closed: 'ही ऑफर बंद झाली आहे.', joined: 'तुम्ही सामील झाला आहात. धन्यवाद!', openBoard: 'लीडरबोर्ड पाहा', choose: 'निवडा', wait: 'कृपया थांबा…',
    errName: 'कृपया तुमचे नाव लिहा.', errPhone: 'कृपया 10 अंकी मोबाइल नंबर लिहा.', errYears: 'कृपया अनुभवाची वर्षे 0 ते 60 मध्ये पूर्ण संख्येत लिहा, किंवा रिकामे सोडा.', errConsent: 'कृपया संमती द्या, किंवा पान बंद करा.',
    errFriend: 'हा कोड आमच्याकडे नाही. कृपया तो तपासून पाहा, किंवा रिकामे सोडा.', errUsed: 'या मोबाइल नंबरने आधीच सामील झाले आहे.', errFull: 'या ऑफरच्या सर्व जागा भरल्या आहेत.',
    board: '{district} लीडरबोर्ड', rank: 'तुमचे स्थान', points: 'गुण', level: 'स्तर', benefitsOf: 'तुमचे फायदे', toNext: '{level} साठी आणखी {n} गुण', earn: 'गुण कसे मिळतात',
    earnBy: { joined: 'सामील झाल्याबद्दल', profile: 'अनुभव आणि कामे सांगितल्याबद्दल', training: 'प्रशिक्षण पूर्ण केल्याबद्दल', friend: 'तुमच्या कोडने मित्र सामील झाल्यावर' },
    code: 'तुमचा कोड', codeHelp: 'मित्राने सामील होताना हा कोड लिहावा.', hidden: 'आणखी {n} सदस्यांनी नाव न दाखवण्यास सांगितले आहे.', forget: 'माझी माहिती हटवा', forgetSure: 'तुमची माहिती आणि गुण लगेच हटवले जातील. पुढे जायचे?', forgotten: 'तुमची माहिती हटवली आहे.', you: 'तुम्ही',
    levels: { Starter: 'प्रारंभिक', Silver: 'सिल्व्हर', Gold: 'गोल्ड' },
    benefits: { Starter: 'निमंत्रणातील ऑफर', Silver: 'प्रत्येक कामाचे पैसे लवकर', Gold: 'जिल्ह्यातील नव्या कामांसाठी पहिली संधी' },
  },
}
