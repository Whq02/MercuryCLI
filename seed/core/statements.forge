:syblock #7b expect sycontents ;

:sycontents
 scope !s
 ( #7d take [ @s unscope R ] systatement #1 )
;

:sycondition #28 expect expr #29 expect ;
:syinit !n annotation #3d expect expr &rtshare mtrt @n bind mtset ;

:syif
 sycondition mtlabel !f @f mtjumpf syblock
 #65736c65 take [
  mtlabel !e @e mtjump @f mtplace #6669 take [ syif | syblock ] @e mtplace
 | @f mtplace ]
;

:syloop
 !c !b G #a0 + q !x G #a8 + q !y
 @b G #a0 + s @c G #a8 + s syblock @x G #a0 + s @y G #a8 + s
;

:sywhile
 mtlabel !t mtlabel !e @t mtplace sycondition @e mtjumpf
 @e @t syloop @t mtjump @e mtplace
;

:syof
 !n slot !a slot !i expr &rtshare mtrt @a mtset #29 expect @n bind !v
 #0 mtint @i mtset mtlabel !t mtlabel !e mtlabel !c @t mtplace
 @i mtget @a mtget site &rtlen mtrt &rtlt mtrt @e mtjumpf
 @a mtget @i mtget &rtindex mtrt @v mtset
 @e @c syloop @c mtplace @i mtget #1 mtint &rtadd mtrt @i mtset
 @t mtjump @e mtplace
;

:syfor
 scope !s #28 expect
 #74736e6f63 take [ name #666f expect syof @s unscope R ]
 #74656c expect name syinit #3b expect
 mtlabel !t mtlabel !c mtlabel !b mtlabel !e
 @t mtplace expr #3b expect @e mtjumpf @b mtjump
 @c mtplace action #29 expect @t mtjump
 @b mtplace @e @c syloop @c mtjump @e mtplace @s unscope
;

:sycase op #65736163 = op #746c7561666564 = ~ ;

:syswitch
 sycondition slot !i @i mtset #7b expect mtlabel !e
 G #a0 + q !x @e G #a0 + s
 (
  #7d take [ @e mtplace @x G #a0 + s R ]
  mtlabel !b mtlabel !n
  (
   #65736163 take [ @i mtget expr #3a expect &rteq mtrt @b mtjumpt
   | #746c7561666564 expect #3a expect @b mtjump ] sycase
  )
  @n mtjump @b mtplace scope !s
  ( sycase op #7d = ~ [ #0 | systatement #1 ] )
  @s unscope @e mtjump @n mtplace #1
 )
;

:sydo
 #74736e6f63 take [ name syinit R ] #74656c take [ name syinit R ]
 #6669 take [ syif R ] #656c696877 take [ sywhile R ] #726f66 take [ syfor R ]
 #686374697773 take [ syswitch R ]
 #6b61657262 take [ G #a0 + q mtjump R ] #65756e69746e6f63 take [ G #a8 + q mtjump R ]
 #6e7275746572 take [
  nl op #3b = ~ op #7d = ~ sycase ~ [ #0 mtlit | expr &rtshare mtrt ] mtleave R
 ]
 action
;

:systatement sydo #3b take P ;
